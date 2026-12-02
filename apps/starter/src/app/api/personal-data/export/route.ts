import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { askForCopy, requireScope } from '@sssb/kit/server-lib/personal-data-routes'
import { withPortErrors } from '../../respond'

/**
 * The signed-in person asks for a copy of their data. The scheduled tick builds it and tells them when it is ready;
 * until then, and while an erasure of them is open (409), there is nothing to download. 501 where the app keeps no
 * storage: a fact of the deployment, not of the request.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const scope = await requireScope(user)
        // Their own copy, when the app's policy lets people ask (`selfExport`): the person is the session's, never the body's.
        authorize(user, scope.orgId, 'export', { type: 'User', ownerId: user.id })
        return askForCopy(user, scope, { by: 'self', subjectUserId: user.id })
    })
}
