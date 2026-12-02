import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { requestErasure } from '@sssb/kit/server-lib/personal-data'
import { personalDataDeps, sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { readJsonObject, withPortErrors } from '../../respond'

/**
 * The signed-in person asks to be erased, confirming with their address typed in full. What happens next is the app's
 * policy (`selfErase`): it is held for the app's days and they may cancel, or it waits for an operator's approval. Their
 * own erasure only: the person is the session's, never the body's.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { confirm } = await readJsonObject(request)
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        // Their own erasure, unless the app's policy says people do not erase themselves (`selfErase: 'none'`: 403).
        authorize(user, scope.orgId, 'erase', { type: 'User', ownerId: user.id })
        // Typed in full, as the screen asks: the server asks again, since the screen is only a screen.
        if (typeof confirm !== 'string' || confirm.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
            return Response.json({ error: 'confirmation-mismatch' }, { status: 400 })
        }
        const { request: created } = await requestErasure(personalDataDeps(), {
            tenantId: scope.tenantId,
            orgId: scope.orgId,
            actor: sessionActor(user),
            by: 'self',
            subjectUserId: user.id,
        })
        return Response.json({ ok: true, requestId: created.id, state: created.state })
    })
}
