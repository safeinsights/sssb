import { recordAuditEvent } from '../db/audit'
import { orgBindingsForSlugs, orgNameForSlugs } from '../db/org-lookup'
import type { DbPort } from '../ports/db'
import type { OrgRows } from './configured-auth'

/**
 * The org rows as the configured auth port reads them (./configured-auth.ts `OrgRows`), from a database: an org's
 * display name, its binding to the identity provider's organization (safeinsights/sssb#438), and a refused binding
 * recorded in the audit trail of the row's tenant (`org.binding-refused`, subject the `Org`). Both adapters' ports are
 * built over it, the fake's over the simulated world's database.
 */
export function orgRowsOf(db: DbPort): OrgRows {
    return {
        name: (tenantSlug, orgSlug) => orgNameForSlugs(db, tenantSlug, orgSlug),
        bindings: (orgSlugs, tenantSlug) => orgBindingsForSlugs(db, orgSlugs, tenantSlug),
        async refused(refusal) {
            await recordAuditEvent(db, {
                tenantId: refusal.tenantId,
                orgId: refusal.orgId,
                actorUserId: refusal.userId,
                action: 'org.binding-refused',
                subjectType: 'Org',
                subjectId: refusal.orgId,
                detail: { reason: refusal.reason, providerOrgId: refusal.providerOrgId },
            })
        },
    }
}
