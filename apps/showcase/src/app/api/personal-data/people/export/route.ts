import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { PersonalDataExportUnavailableError, requestExport } from '@sssb/kit/server-lib/personal-data'
import { personalDataDeps, sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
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
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        if (typeof userId !== 'string' || !userId) return Response.json({ error: 'invalid-payload' }, { status: 400 })
        authorize(user, scope.orgId, 'export', { type: 'User', ownerId: userId })
        try {
            const { request: created } = await requestExport(personalDataDeps(), {
                tenantId: scope.tenantId,
                orgId: scope.orgId,
                actor: sessionActor(user),
                by: 'operator',
                subjectUserId: userId,
            })
            return Response.json({ ok: true, requestId: created.id, state: created.state })
        } catch (error) {
            if (error instanceof PersonalDataExportUnavailableError) {
                return Response.json({ error: 'export-unavailable' }, { status: 501 })
            }
            throw error
        }
    })
}
