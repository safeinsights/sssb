import type { AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { orgIdForSlug, type OrgIdentity } from './org-lookup'
import { keptSessionOrg } from './session-org'
import { tenantIdForSlug } from './tenant-lookup'

/**
 * The tenant and team of a signed-in person's session, as ids (safeinsights/sssb#1232). The auth port has already read
 * the session's team row, to check it against the identity provider's organization, so for the `AuthUser` it returned
 * these answer from that row, with no database call. Otherwise they read, as `tenantIdForSlug` and `orgIdForSlug` do.
 *
 * Pass the user object the auth port returned, itself: a copy (`{ ...user }`) has no row kept for it, and is read. So
 * is a person under a fixed org source, for whom the port reads no row; one whose team has no row; and any call after
 * this process's kit wrote any org or tenant row. What they answer is for `user.tenantSlug` and `user.orgSlug` alone,
 * and nothing is kept past the user object (./session-org.ts).
 *
 * Neither authorizes: `authorize(user, org.id, …)` does, and still checks the id against the kit's latest read of the
 * session's slugs.
 */

/** The row kept for `user`, once the database is ready: a simulated world opened again since holds other rows. */
async function keptRow(db: DbPort, user: AuthUser): Promise<ReturnType<typeof keptSessionOrg>> {
    if (keptSessionOrg(db, user) === null) return null
    await db.ready()
    return keptSessionOrg(db, user)
}

/**
 * The session's active team, `{ id, slug, tenantId }` from one row: what a route hands `authorize(user, org.id, …)` and
 * `db.withTenant(org.tenantId, …)`. Null for a person in no team, and when the tenant or the team has no row.
 */
export async function sessionOrgOf(db: DbPort, user: AuthUser): Promise<OrgIdentity | null> {
    if (user.orgSlug === '') return null
    const row = await keptRow(db, user)
    if (row) return row as OrgIdentity
    const { orgSlug } = user
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    const id = tenantId === null ? null : await orgIdForSlug(db, tenantId, orgSlug)
    return tenantId === null || id === null ? null : ({ id, slug: orgSlug, tenantId } as OrgIdentity)
}

/** The session's tenant id, for what is the person's across their teams; null when the tenant has no row. */
export async function sessionTenantOf(db: DbPort, user: AuthUser): Promise<string | null> {
    return (await keptRow(db, user))?.tenantId ?? tenantIdForSlug(db, user.tenantSlug)
}
