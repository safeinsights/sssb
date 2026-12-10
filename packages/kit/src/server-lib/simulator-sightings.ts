import type { AuthOrgSource } from '../adapters/auth-tenancy'
import type { PeopleDirectoryStrategy } from '../adapters/people-directory'
import type { PersonSighting } from '../components/simulator/people-app'
import { PEOPLE_DIRECTORY_MAX_IDS } from '../core/people-directory'
import { listOrgsForWorld, orgBindingsForSlugs } from '../db/org-lookup'
import type { DbPort } from '../ports/db'

/**
 * Where the people directory has seen each of the simulated world's people, by their id, and when it last recorded
 * them (safeinsights/sssb#474), for the Simulator's People tab (./simulator-api.ts). Asked as a name would be: one team
 * of the person's own tenant at a time, under that team's binding now. Under a fixed org source that is the home team
 * alone; under the provider's organizations an unbound team is never asked, since nobody reads names there. A former
 * member of a team still shows there, as the team's trail still names them. Nothing from a strategy that keeps no
 * sightings (the directory off).
 */
export async function peopleSightings(
    db: DbPort,
    directory: Pick<PeopleDirectoryStrategy, 'lastSeen'>,
    orgSource: AuthOrgSource,
    people: readonly { id: string; tenantSlug: string }[],
): Promise<Map<string, PersonSighting[]>> {
    const found = new Map<string, PersonSighting[]>()
    if (!directory.lastSeen) return found
    const orgs = await listOrgsForWorld(db)
    for (const tenantSlug of new Set(people.map((person) => person.tenantSlug))) {
        const slugs = orgs
            .filter((org) => org.tenantSlug === tenantSlug)
            .map((org) => org.slug)
            .filter((slug) => orgSource.kind !== 'fixed' || slug === orgSource.homeOrgSlug)
        const rows = await orgBindingsForSlugs(db, slugs, tenantSlug)
        const ids = people.filter((person) => person.tenantSlug === tenantSlug).map((person) => person.id)
        for (const row of rows.sort((a, b) => a.slug.localeCompare(b.slug))) {
            if (orgSource.kind === 'provider' && row.providerOrgId === null) continue
            const scope = {
                tenantId: row.tenantId,
                orgId: row.id,
                providerOrgId: orgSource.kind === 'fixed' ? null : row.providerOrgId,
            }
            for (let from = 0; from < ids.length; from += PEOPLE_DIRECTORY_MAX_IDS) {
                const asked = ids.slice(from, from + PEOPLE_DIRECTORY_MAX_IDS)
                for (const [id, at] of await directory.lastSeen(scope, asked)) {
                    found.set(id, [...(found.get(id) ?? []), { orgSlug: row.slug, at: at.toISOString() }])
                }
            }
        }
    }
    return found
}
