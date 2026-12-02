import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { askForCopy, requireScope } from '@sssb/kit/server-lib/personal-data-routes'
import { readJsonObject, withPortErrors } from '../../../respond'

/**
 * An operator asks for someone's copy of their data. Asking is the operators' act (`export` on another person's
 * account is `manageAll`'s alone); DOWNLOADING it never is: the copy goes to the person it is about, through their own
 * session, and no route here serves it to an operator.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { userId } = await readJsonObject(request)
        const scope = await requireScope(user)
        if (typeof userId !== 'string' || !userId) return Response.json({ error: 'invalid-payload' }, { status: 400 })
        authorize(user, scope.orgId, 'export', { type: 'User', ownerId: userId })
        return askForCopy(user, scope, { by: 'operator', subjectUserId: userId })
    })
}
