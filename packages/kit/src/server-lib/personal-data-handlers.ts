import { auth } from '../adapters/index'
import { authorize } from '../authz/authorize'
import { askForCopy, requireScope, selfViewFor } from './personal-data-routes'
import { refuseOtherMethod, withPortErrors } from './route-respond'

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
 * Each handler's name ends with the one verb to mount it as, and it refuses any other method first (a `GET` handler takes `HEAD` too)
 * (`refuseOtherMethod`): mounted under another verb it answers 405. The service functions behind them take an actor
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
