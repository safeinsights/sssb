import { auth } from '@sssb/kit/adapters/index'
import { authorize, canInActiveOrg } from '@sssb/kit/authz/authorize'
import { moveErasure, refusedAsMissing, requestForRoute, requireScope } from '@sssb/kit/server-lib/personal-data-routes'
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
