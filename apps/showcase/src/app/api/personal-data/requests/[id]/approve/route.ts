import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { approveRequest } from '@sssb/kit/server-lib/personal-data'
import { personalDataDeps, sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { requireUuidParam, withPortErrors } from '../../../../respond'

/**
 * Approves a person's erasure request: the operators' act alone. The session alone decides it (whom it is about does
 * not), so `authorize` comes before the request is looked up, and a person who may not hears the same refusal whether
 * the id names a request or not.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        authorize(user, scope.orgId, 'approve', { type: 'PersonalDataRequest', orgId: scope.orgId })
        const moved = await approveRequest(personalDataDeps(), {
            tenantId: scope.tenantId,
            requestId: id,
            actor: sessionActor(user),
        })
        return Response.json({ ok: true, requestId: moved.id, state: moved.state })
    })
}
