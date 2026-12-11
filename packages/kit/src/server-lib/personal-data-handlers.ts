import { auth } from '../adapters/index'
import { authorize, canInActiveOrg } from '../authz/authorize'
import {
    askForCopy,
    askForErasure,
    moveErasure,
    redirectToCopy,
    refuseCrossSiteDownload,
    refusedAsMissing,
    requestForRoute,
    requireScope,
    selfViewFor,
    stepUpForPersonalData,
} from './personal-data-routes'
import { readJsonObject, refuseOtherMethod, requireUuidParam, withPortErrors } from './route-respond'

/**
 * The person's own personal-data route handlers, shipped in the kit so an app mounts each with one line instead of
 * copying it (safeinsights/sssb#472, ADR-0016 decision 8):
 *
 *     // src/app/api/personal-data/export/route.ts
 *     export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
 *
 * Each is a plain function, written as an app's route body is, and the authorization scan judges it here, in the kit's
 * own source, by the rules it judges a route by (`@sssb/kit/authz/route-scan`, "THE KIT'S OWN HANDLERS"): it opens
 * with `withPortErrors(request, …)` (`./route-respond.ts`, the cross-site guard), resolves the caller with
 * `auth.requireUser()`, and calls `authorize(...)` on its own path with the subject fixed here. No exemption or gate
 * stands in for that, so a route of the same name that an app writes for itself is judged on its own body, as before.
 *
 * Each handler's name ends with the one verb to mount it as, and it refuses any other method first
 * (`refuseOtherMethod`; a `GET` handler takes `HEAD` too): mounted under another verb it answers 405. The service functions behind them take an actor
 * the handler has already authorized (`./personal-data-routes.ts`).
 */

/**
 * The signed-in person's own "Your data" state (mount as `GET` at `src/app/api/personal-data/route.ts`): what the app
 * offers them (a copy of their data, erasing themselves), the erasure they have open, and their latest copy. Only the
 * session's own person: no id is read from the request, so there is no one else to ask about.
 */
export async function ownDataGET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const scope = await requireScope(user)
        // A read of the person's own account: the self-only subject, which any signed-in person holds for themselves.
        authorize(user, scope.orgId, 'update', { type: 'User', ownerId: user.id })
        return Response.json(await selfViewFor(user, scope))
    })
}

/**
 * The signed-in person asks for a copy of their data (mount as `POST` at `src/app/api/personal-data/export/route.ts`).
 * The scheduled tick builds it and tells them when it is ready; until then, and while an erasure of them is open (409),
 * there is nothing to download. 501 where the app keeps no storage: a fact of the deployment, not of the request. The
 * caller is asked for a recent second factor where the deployment requires one of them (`askForCopy`).
 */
export async function askForOwnCopyPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const scope = await requireScope(user)
        // Their own copy, when the app's policy lets people ask (`selfExport`): the person is the session's, never the body's.
        authorize(user, scope.orgId, 'export', { type: 'User', ownerId: user.id })
        return askForCopy(user, scope, { by: 'self', subjectUserId: user.id })
    })
}

/** The `[id]` segment of the two routes that act on one request. */
type RequestParams = { params: Promise<{ id: string }> }

/**
 * Sends the signed-in person to a short-lived link to their copy (mount as `GET` at
 * `src/app/api/personal-data/export/[id]/download/route.ts`). The copy is theirs alone: `download` on a request is
 * decided by the person it is about, through a session, before anything an operator holds, so an operator, another
 * person and a stranger all get what a missing copy gets, the same 404 with the same body. A request the browser marks
 * as sent by another site is refused (`refuseCrossSiteDownload`). The link is signed for five minutes and every
 * download is audited. `?check` is the browser asking whether the download would be let through, so a recent second factor can
 * be asked for in a dialog before it navigates here: only the subject, authorized above, is ever answered, with a 204.
 */
export async function downloadOwnCopyGET(request: Request, context: RequestParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const refused = refuseCrossSiteDownload(request)
        if (refused) return refused
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await requireScope(user)
        // A missing copy and a refusal below are the one NotFoundError, so `withPortErrors` gives both one answer.
        const found = await requestForRoute(scope, id, 'export')
        try {
            authorize(user, scope.orgId, 'download', {
                type: 'PersonalDataRequest',
                ...(found.subjectUserId !== null && { ownerId: found.subjectUserId }),
            })
        } catch (error) {
            throw refusedAsMissing(error)
        }
        if (new URL(request.url).searchParams.has('check')) {
            await stepUpForPersonalData(user)
            return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
        }
        return redirectToCopy(user, scope, id)
    })
}

/**
 * The signed-in person asks to be erased (mount as `POST` at `src/app/api/personal-data/erase/route.ts`), confirming
 * with their address typed in full (400 `confirmation-mismatch` otherwise). What happens next is the app's policy
 * (`selfErase`): it is held for the app's days and they may cancel, or it waits for an operator's approval. Their own
 * erasure only: the person is the session's, never the body's.
 */
export async function askToBeErasedPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const { confirm } = await readJsonObject(request)
        const scope = await requireScope(user)
        // Their own erasure, unless the app's policy says people do not erase themselves (`selfErase: 'none'`: 403).
        authorize(user, scope.orgId, 'erase', { type: 'User', ownerId: user.id })
        // Typed in full, as the screen asks: the server asks again, since the screen is only a screen.
        if (typeof confirm !== 'string' || confirm.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
            return Response.json({ error: 'confirmation-mismatch' }, { status: 400 })
        }
        return askForErasure(user, scope, { by: 'self', subjectUserId: user.id })
    })
}

/**
 * Cancels an erasure before it runs (mount as `POST` at `src/app/api/personal-data/requests/[id]/cancel/route.ts`):
 * the person cancels one they started themselves, while it is waiting or held; an operator cancels any. The service
 * does not look at who asks, so this handler's `authorize` is the whole check, and it reads the request first: who may
 * cancel depends on the request (whom it is about, who started it, its state). A request that does not exist, another
 * person's, and one this person may not cancel are answered alike (404).
 */
export async function cancelErasurePOST(request: Request, context: RequestParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await requireScope(user)
        const found = await requestForRoute(scope, id, 'erase')
        try {
            authorize(user, scope.orgId, 'cancel', {
                type: 'PersonalDataRequest',
                orgId: scope.orgId,
                ...(found.subjectUserId !== null && { ownerId: found.subjectUserId }),
                requestedBy: found.requestedBy,
                requestState: found.state,
            })
        } catch (error) {
            throw refusedAsMissing(error)
        }
        // A person cancels only while it is waiting or held; an operator from any state it can still be cancelled from.
        const operator = canInActiveOrg(user, 'approve', 'PersonalDataRequest')
        return moveErasure('cancel', user, scope, id, operator ? undefined : ['requested', 'held'])
    })
}
