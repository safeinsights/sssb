import { auth, db, erasureLog } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import type { PersonalDataAcceptanceHit } from '@sssb/kit/core/personal-data-view'
import { listUserAcceptanceRecords } from '@sssb/kit/db/agreements'
import { findErasedPseudonyms } from '@sssb/kit/server-lib/personal-data'
import { sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { readJsonObject, withPortErrors } from '../../respond'

/**
 * Shows an agreement acceptance a person disputes after their erasure: the address they give is hashed under the erasure
 * log's key, and the acceptances kept under the evidence pseudonym of each erased person who held it are returned.
 * The operators' act alone (it reads the log). 501 where the app keeps no erasure log (no storage).
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { email } = await readJsonObject(request)
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        authorize(user, scope.orgId, 'read', { type: 'PersonalDataRequest', orgId: scope.orgId })
        if (typeof email !== 'string' || !email.includes('@')) {
            return Response.json({ error: 'invalid-payload' }, { status: 400 })
        }
        if (!erasureLog) return Response.json({ error: 'erasure-log-unavailable' }, { status: 501 })
        const pseudonyms = await findErasedPseudonyms(erasureLog, scope.tenantId, email)
        const hits: PersonalDataAcceptanceHit[] = []
        for (const pseudonym of pseudonyms) {
            const kept = await listUserAcceptanceRecords(db, scope.tenantId, pseudonym)
            hits.push({
                pseudonym,
                acceptances: kept.map((a) => ({
                    agreementId: a.agreementId,
                    version: a.version,
                    acceptedAt: a.acceptedAt,
                })),
            })
        }
        return Response.json({ hits })
    })
}
