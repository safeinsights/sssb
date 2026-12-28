import type { DbPort } from '../ports/db'
import { orgBindingsForSlugs, orgIdForSlug, type OrgIdentity } from './org-lookup'
import { tenantIdForSlug } from './tenant-lookup'

/**
 * The team a session's two slugs name, or null where the tenant or the team has no row: for a session the auth port read
 * no row with, as under a fixed org source (./session-scope.ts, and a first sighting's home org in
 * ../adapters/people-directory.ts). Internal: an app reaches it through `sessionOrgOf`.
 *
 * One joined read, which notes the tenant's row and the team's as the two lookups do (./session-org.ts). `authorize`
 * rests on those notes, and only the two lookups can note the tenant without the team, that the tenant has no such team
 * any more, and that no tenant has the slug. So they are asked where the read finds nothing: one call more than they
 * alone would take, where a session's team or tenant has no row.
 *
 * The row is answered only where it carries both slugs. The read leaves the tenant out when it is handed none, and a team
 * of that slug in another tenant is never the session's.
 */
export async function orgBySlugs(db: DbPort, tenantSlug: string, orgSlug: string): Promise<OrgIdentity | null> {
    const rows = await orgBindingsForSlugs(db, [orgSlug], tenantSlug)
    const row = rows.find((found) => found.tenantSlug === tenantSlug && found.slug === orgSlug)
    if (row) return { id: row.id, slug: row.slug, tenantId: row.tenantId } as OrgIdentity
    const tenantId = await tenantIdForSlug(db, tenantSlug)
    const id = tenantId === null ? null : await orgIdForSlug(db, tenantId, orgSlug)
    return tenantId === null || id === null ? null : ({ id, slug: orgSlug, tenantId } as OrgIdentity)
}
