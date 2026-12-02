import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { PersonalDataExportUnavailableError, requestExport } from '@sssb/kit/server-lib/personal-data'
import { personalDataDeps, sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { withPortErrors } from '../../respond'

/**
 * The signed-in person asks for a copy of their data. The scheduled tick builds it and tells them when it is ready;
 * until then, and while an erasure of them is open (409), there is nothing to download. 501 where the app keeps no
 * storage: a fact of the deployment, not of the request.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        // Their own copy, when the app's policy lets people ask (`selfExport`): the person is the session's, never the body's.
        authorize(user, scope.orgId, 'export', { type: 'User', ownerId: user.id })
        try {
            const { request: created } = await requestExport(personalDataDeps(), {
                tenantId: scope.tenantId,
                orgId: scope.orgId,
                actor: sessionActor(user),
                by: 'self',
                subjectUserId: user.id,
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
