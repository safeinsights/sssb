import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { askForCopy, requireScope } from '@sssb/kit/server-lib/personal-data-routes'
import { readJsonObject, withPortErrors } from '../../../respond'

/**
 * An operator asks for someone's copy of their data. Asking here is the operators' act alone: the route first asks for
 * what only an operator holds (`approve` on a request, `manageAll`'s), whatever id the body names, so a person asks for
 * their own copy through `export/route.ts` and the app's policy instead. DOWNLOADING it is never an operator's: the copy
 * goes to the person it is about, through their own session, and no route here serves it to an operator.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { userId } = await readJsonObject(request)
        const scope = await requireScope(user)
        if (typeof userId !== 'string' || !userId) return Response.json({ error: 'invalid-payload' }, { status: 400 })
        // The operators' route: a person's own export goes through the self-service route (the app's policy; a copy asks for
        // no typed confirmation, unlike an erasure), so this first asks for what only an operator holds, whatever id the
        // body names.
        authorize(user, scope.orgId, 'approve', { type: 'PersonalDataRequest', orgId: scope.orgId })
        authorize(user, scope.orgId, 'export', { type: 'User', ownerId: userId })
        return askForCopy(user, scope, { by: 'operator', subjectUserId: userId })
    })
}
