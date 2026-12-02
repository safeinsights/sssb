import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { listOpenPersonalDataRequests } from '@sssb/kit/db/personal-data'
import { sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { buildOperatorRow } from '@sssb/kit/server-lib/personal-data-views'
import { withPortErrors } from '../../respond'

/**
 * The tenant's open personal-data requests, for the operators' screen. `read` on a request is the operators' alone (a
 * team admin has only the one pause, from a held notice), so anyone else gets 403 before the table is read.
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        authorize(user, scope.orgId, 'read', { type: 'PersonalDataRequest', orgId: scope.orgId })
        const requests = await listOpenPersonalDataRequests(db, scope.tenantId)
        return Response.json({ requests: requests.map(buildOperatorRow) })
    })
}
