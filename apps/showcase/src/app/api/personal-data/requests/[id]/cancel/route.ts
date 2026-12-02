import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { getPersonalDataRequest } from '@sssb/kit/db/personal-data'
import { ForbiddenError, NotFoundError } from '@sssb/kit/ports/errors'
import { cancelRequest } from '@sssb/kit/server-lib/personal-data'
import { personalDataDeps, sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { requireUuidParam, withPortErrors } from '../../../../respond'

/**
 * Cancels an erasure before it runs: the person cancels one they started themselves, while it is waiting or held; an
 * operator cancels any. The service does not look at who asks, so this route's `authorize` is the whole check, and it
 * reads the request first: who may cancel depends on the request (whom it is about, who started it, its state).
 * A request that does not exist, another person's, and one this person may not cancel are answered alike (404).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        const found = await getPersonalDataRequest(db, scope.tenantId, id)
        if (!found || found.kind !== 'erase') throw new NotFoundError()
        try {
            authorize(user, scope.orgId, 'cancel', {
                type: 'PersonalDataRequest',
                orgId: scope.orgId,
                ownerId: found.subjectUserId ?? undefined,
                requestedBy: found.requestedBy,
                requestState: found.state,
            })
        } catch (error) {
            throw error instanceof ForbiddenError ? new NotFoundError() : error
        }
        const cancelled = await cancelRequest(personalDataDeps(), {
            tenantId: scope.tenantId,
            requestId: id,
            actor: sessionActor(user),
        })
        return Response.json({ ok: true, requestId: cancelled.id, state: cancelled.state })
    })
}
