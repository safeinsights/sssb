import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { askForErasure, requireScope } from '@sssb/kit/server-lib/personal-data-routes'
import { readJsonObject, withPortErrors } from '../../../respond'

/**
 * An operator starts the erasure of a person: held for the app's days, the person's teams' admins told, then run by the
 * scheduled tick. Starting one for someone else is the operators' act alone (`erase` on another person's account is
 * `manageAll`'s), whatever the app's policy lets people do for themselves.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { userId } = await readJsonObject(request)
        const scope = await requireScope(user)
        if (typeof userId !== 'string' || !userId) return Response.json({ error: 'invalid-payload' }, { status: 400 })
        authorize(user, scope.orgId, 'erase', { type: 'User', ownerId: userId })
        return askForErasure(user, scope, { by: 'operator', subjectUserId: userId })
    })
}
