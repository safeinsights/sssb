import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import {
    redirectToCopy,
    refuseCrossSiteDownload,
    refusedAsMissing,
    requestForRoute,
    requireScope,
    stepUpForPersonalData,
} from '@sssb/kit/server-lib/personal-data-routes'
import { requireUuidParam, withPortErrors } from '../../../../respond'

/**
 * Sends the signed-in person to a short-lived link to their copy. The copy is theirs alone: `download` on a request is
 * decided by the person it is about, through a session, before anything an operator holds, so an operator, another person
 * and a stranger all get what a missing copy gets, the same 404 with the same body. The link is signed for five minutes
 * and every download is audited.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    return withPortErrors(request, async () => {
        const refused = refuseCrossSiteDownload(request)
        if (refused) return refused
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await requireScope(user)
        // A missing copy and a refusal below are the one NotFoundError, so withPortErrors gives both one answer.
        const found = await requestForRoute(scope, id, 'export')
        try {
            authorize(user, scope.orgId, 'download', {
                type: 'PersonalDataRequest',
                ...(found.subjectUserId !== null && { ownerId: found.subjectUserId }),
            })
        } catch (error) {
            throw refusedAsMissing(error)
        }
        // `?check` is the browser asking whether the download would be let through, so a recent second factor can be asked
        // for in a dialog before it navigates here: only the subject, authorized above, is ever answered.
        if (new URL(request.url).searchParams.has('check')) {
            await stepUpForPersonalData(user)
            return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
        }
        return redirectToCopy(user, scope, id)
    })
}
