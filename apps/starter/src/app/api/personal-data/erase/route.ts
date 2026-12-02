import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { askForErasure, requireScope } from '@sssb/kit/server-lib/personal-data-routes'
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
        const scope = await requireScope(user)
        // Their own erasure, unless the app's policy says people do not erase themselves (`selfErase: 'none'`: 403).
        authorize(user, scope.orgId, 'erase', { type: 'User', ownerId: user.id })
        // Typed in full, as the screen asks: the server asks again, since the screen is only a screen.
        if (typeof confirm !== 'string' || confirm.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
            return Response.json({ error: 'confirmation-mismatch' }, { status: 400 })
        }
        return askForErasure(user, scope, { by: 'self', subjectUserId: user.id })
    })
}
