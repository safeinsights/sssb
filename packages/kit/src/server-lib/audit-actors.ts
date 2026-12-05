import { authorize } from '../authz/authorize'
import { type AuditActors, auditActorsOf } from '../core/audit'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthPort, AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'

/**
 * The names for the audit rows of the session's own org (safeinsights/sssb#455): the members of `user.orgSlug`, as
 * the auth port lists them, bound to that org's id, for `describeAuditEvent` and `resolveAuditActor`
 * (`@sssb/kit/core/audit`).
 *
 * It authorizes before it lists: a person who may not read the team's member list (`Membership`, the role `none`
 * included) gets a `ForbiddenError`, so nobody learns a name through the trail that the team's own page would not show
 * them. Only the session's own org: the role the session carries is its role there, and no other. Only the list the
 * port gives of current members: an erased person's pseudonym, a person who has left, and a machine are never looked
 * up anywhere, so nothing here asks the identity provider about anyone by id.
 *
 * Call it once per page, and pass rows of the same org: `resolveAuditActor` names nobody from another org's rows.
 */
export async function loadAuditActors(
    deps: { db: DbPort; auth: Pick<AuthPort, 'listMembers'> },
    user: AuthUser,
): Promise<AuditActors> {
    authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })
    const tenantId = await tenantIdForSlug(deps.db, user.tenantSlug)
    const orgId = tenantId === null ? null : await orgIdForSlug(deps.db, tenantId, user.orgSlug)
    // A session whose org has no row names nobody, rather than names under an id no row carries.
    if (orgId === null) return auditActorsOf('', [])
    return auditActorsOf(orgId, await deps.auth.listMembers(user.orgSlug))
}
