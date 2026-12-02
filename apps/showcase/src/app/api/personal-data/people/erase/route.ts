import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { requestErasure } from '@sssb/kit/server-lib/personal-data'
import { personalDataDeps, sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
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
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        if (typeof userId !== 'string' || !userId) return Response.json({ error: 'invalid-payload' }, { status: 400 })
        authorize(user, scope.orgId, 'erase', { type: 'User', ownerId: userId })
        const { request: created } = await requestErasure(personalDataDeps(), {
            tenantId: scope.tenantId,
            orgId: scope.orgId,
            actor: sessionActor(user),
            by: 'operator',
            subjectUserId: userId,
        })
        return Response.json({ ok: true, requestId: created.id, state: created.state })
    })
}
