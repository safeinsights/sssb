import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { requireScope, selfViewFor } from '@sssb/kit/server-lib/personal-data-routes'
import { withPortErrors } from '../respond'

/**
 * The signed-in person's own "Your data" state: what the app offers them (a copy of their data, erasing themselves), the
 * erasure they have open, and their latest copy. Only the session's own person: no id is read from the request, so
 * there is no one else to ask about.
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const scope = await requireScope(user)
        // A read of the person's own account: the self-only subject, which any signed-in person holds for themselves.
        authorize(user, scope.orgId, 'update', { type: 'User', ownerId: user.id })
        return Response.json(await selfViewFor(user, scope))
    })
}
