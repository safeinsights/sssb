import type { SeedAgreement, SeedJobSchedule, SeedOrg, SeedPerson, SeedTenant } from '@sssb/kit/seed/contracts'

/**
 * This app's seed world: the tenants, teams and people a simulated world starts from, and that every sign-in picker lists.
 *
 * WHY IT LIVES INSIDE THE APP (and not in a `packages/*-seed` workspace like SSSB's reference
 * app's `@app/seed`): the seed IS app content. The framework never imports it directly — it reads
 * `@sssb/app-config/seed`, which re-exports this file — so its location is entirely the app's choice, and
 * an app-local module is one fewer workspace package to keep. It also
 * proves `@sssb/kit/seed/contracts` is a real published surface rather than a private arrangement with one
 * package: this world fills the same contracts with no `@app/seed` anywhere in sight.
 *
 * WHAT A WORLD NEEDS, whoever is in it: two tenants, the fewest that show their isolation; a team in each with an admin,
 * who can invite; in one of the teams, a staff member and a plain member too, so the screens show what each may do.
 *
 * This content came with the generated app, and every sign-in picker lists all of it. Replace it with
 * your own world rather than adding yours beside it (SSSB's adoption guide says what else the generated
 * app still shows). The tests name these people only through `tests/people.ts`, which `src/seed/people.test.ts` holds to
 * this file. The page frame names a tenant by its entry in `tenants` below (`findTenant`) and shows the slug of any
 * other.
 */

export type {
    PersonRole,
    SeedAgreement,
    SeedAgreementGating,
    SeedAgreementKind,
    SeedJobSchedule,
    SeedMembership,
    SeedOrg,
    SeedPerson,
    SeedScheduleSpec,
    SeedTenant,
} from '@sssb/kit/seed/contracts'

export const tenants: SeedTenant[] = [
    { slug: 'northwind', name: 'Northwind', themePrimaryColor: 'teal', themeRadius: 'sm' },
    { slug: 'westgate', name: 'Westgate', themePrimaryColor: 'grape', themeRadius: 'xl' },
]

/**
 * The teams. The operator team is the one `staffOrgSlug` in ../app-config/abilities.ts names: the two slugs must agree. A
 * member of it with standing may manage everything in its tenant, and in no other, past the per-subject rules, so it is
 * never a customer's team; a customer placed in it would be an operator, and no rule's denial could be seen from there.
 */
export const organizations: SeedOrg[] = [
    { slug: 'ops', name: 'Operations', tenantSlug: 'northwind' },
    { slug: 'platform', name: 'Platform', tenantSlug: 'northwind' },
    { slug: 'field', name: 'Field Team', tenantSlug: 'westgate' },
]

export const people: SeedPerson[] = [
    {
        id: 'person-owner',
        name: 'Nadia Owner',
        email: 'nadia.owner@example.test',
        locale: 'en',
        tenantSlug: 'northwind',
        memberships: [{ orgSlug: 'ops', role: 'admin' }],
        restricted: false,
    },
    {
        // The role `staff` manages the team, below its admin. It is not membership of the operator team.
        id: 'person-staff',
        name: 'Lena Staff',
        email: 'lena.staff@example.test',
        locale: 'en',
        tenantSlug: 'northwind',
        memberships: [{ orgSlug: 'ops', role: 'staff' }],
        restricted: false,
    },
    {
        id: 'person-teammate',
        name: 'Tomás Compañero',
        email: 'tomas.companero@example.test',
        locale: 'es',
        tenantSlug: 'northwind',
        memberships: [{ orgSlug: 'ops', role: 'member' }],
        restricted: false,
    },
    {
        // An operator: a member of the operator team alone.
        id: 'person-operator',
        name: 'Priya Operator',
        email: 'priya.operator@example.test',
        locale: 'en',
        tenantSlug: 'northwind',
        memberships: [{ orgSlug: 'platform', role: 'admin' }],
        restricted: false,
    },
    {
        // The other tenant's admin, who must see nothing the first tenant writes.
        id: 'person-other-tenant',
        name: 'Wes Westgate',
        email: 'wes.westgate@example.test',
        locale: 'en',
        tenantSlug: 'westgate',
        memberships: [{ orgSlug: 'field', role: 'admin' }],
        restricted: false,
    },
]

/** No agreements: the access-gate capability is registered-but-empty, like most of this app's seam. */
export const agreements: SeedAgreement[] = []

/** No recurring work: this app registers no job kinds, so nothing is scheduled. */
export const jobSchedules: SeedJobSchedule[] = []

export function findTenant(slug: string): SeedTenant | undefined {
    return tenants.find((t) => t.slug === slug)
}

export function findOrg(slug: string): SeedOrg | undefined {
    return organizations.find((o) => o.slug === slug)
}
