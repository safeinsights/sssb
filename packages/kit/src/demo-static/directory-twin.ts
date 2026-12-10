import type { SeedPerson } from '@sssb/app-config/seed'
import { hasStanding } from '../core/roles'

/**
 * The static demo's twin of the `people_directory` table and of what records it from a session
 * (../adapters/people-directory.ts), in memory (ADR-0006): the demo signs a person in, and they are seen in the team
 * they act in. The demo runs the provider's organizations alone, so only a person with standing in a team of their own
 * is recorded there. The name rule is the server's in short: none that holds an `@`, and no address unless verified.
 */
export interface DemoSighting {
    personId: string
    orgSlug: string
    name: string | null
    email: string | null
    firstSeenAt: string
    lastSeenAt: string
}

/** `rows` with `person` seen in `orgSlug` at `at`; unchanged when they have no standing there. */
export function recordDemoSighting(
    rows: readonly DemoSighting[],
    person: SeedPerson,
    orgSlug: string,
    name: string,
    at: string,
): readonly DemoSighting[] {
    const membership = person.memberships.find((m) => m.orgSlug === orgSlug)
    if (!membership || !hasStanding(membership.role)) return rows
    const same = (row: DemoSighting) => row.personId === person.id && row.orgSlug === orgSlug
    const trimmed = name.trim()
    const sighting: DemoSighting = {
        personId: person.id,
        orgSlug,
        name: trimmed === '' || trimmed.includes('@') ? null : trimmed,
        email: person.emailVerified === false ? null : person.email,
        firstSeenAt: rows.find(same)?.firstSeenAt ?? at,
        lastSeenAt: at,
    }
    return [...rows.filter((row) => !same(row)), sighting]
}
