import { auth, db, storageInUse } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { getPersonalDataRequest } from '@sssb/kit/db/personal-data'
import { ForbiddenError, NotFoundError } from '@sssb/kit/ports/errors'
import { downloadExport } from '@sssb/kit/server-lib/personal-data'
import { sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { requireUuidParam, withPortErrors } from '../../../../respond'

/**
 * Sends the signed-in person to a short-lived link to their copy. The copy is theirs alone: `download` on a request is
 * decided by the person it is about, through a session, before anything an operator holds, so an operator, another person
 * and a stranger all get what a missing copy gets, the same 404 with the same body. The link is signed for five minutes
 * and every download is audited.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        const found = await getPersonalDataRequest(db, scope.tenantId, id)
        // A missing copy and a refusal below are the one NotFoundError, so withPortErrors gives both one answer.
        if (!found || found.kind !== 'export') throw new NotFoundError()
        try {
            authorize(user, scope.orgId, 'download', {
                type: 'PersonalDataRequest',
                ownerId: found.subjectUserId ?? undefined,
            })
        } catch (error) {
            throw error instanceof ForbiddenError ? new NotFoundError() : error
        }
        const { url } = await downloadExport(
            { db, storage: storageInUse },
            { tenantId: scope.tenantId, requestId: id, actor: sessionActor(user) },
        )
        return new Response(null, { status: 303, headers: { location: url } })
    })
}
