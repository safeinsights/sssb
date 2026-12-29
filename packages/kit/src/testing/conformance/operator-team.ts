import { existsSync } from 'node:fs'
import path from 'node:path'
import { organizations, people, tenants } from '@sssb/app-config/seed'
import { operatorOrgSlug } from '../../core/operator-org'
import { hasStanding } from '../../core/roles'
import type { SeedOrg, SeedPerson, SeedTenant } from '../../seed/contracts'
import type { CheckImpl } from './types'

/**
 * `operator-team`: the team `staffOrgSlug` names is in the app's seed, with somebody in it (safeinsights/sssb#1335).
 * The operators are the people with standing in the team of that slug, so a slug that names no team, or a team nobody
 * holds a role in, is an app with no operators, and no other gate says so. The seed is what the check can read of the app's teams (a deployment's are the identity provider's), and
 * it is the world the app is developed and tested in.
 *
 * ONE TEAM of the slug is judged, the one somebody can act in. The seeder makes no row for a team whose tenant the seed
 * lacks, and binds the provider's one organization of a slug to the first row it makes of it (`../../db/seed.ts`): the
 * members of another tenant's team of that slug are placed in no org. A single tenancy (`params.auth.tenancy`) admits
 * its own tenant's people only, so where the seed has that tenant, the team must be its. A seed that does not have it
 * (demo tenants under a tenant each deployment names) is not judged by it: a deployment never loads the seed, and the
 * simulated world is single only where `AUTH_TENANCY` says so.
 *
 * Under a fixed org source (`params.auth.orgSource`) there are no operators: everyone is placed in one home org with
 * the role `none` or `restricted`, and `fixedOrgProblem` refuses the pairing that would make them operators. So the
 * check passes there, whatever the slug names. An app with no operators says so, `staffOrgSlug: null`, and passes too:
 * no team matches it (`isOperatorOrg`). An opt-out still leaves the check out, but not the slug: the match is on the slug
 * alone, so a usable one makes operators of whichever team takes it (safeinsights/sssb#1373).
 *
 * An empty slug, or one of another type, fails both tests with the message `operatorOrgSlug` throws.
 */
export const operatorTeam: CheckImpl = {
    tests: {
        'staffOrgSlug names a team of the seed': async ({ appDir }) => {
            const slug = operatorOrgSlug()
            const loaded = await paramsOf(appDir)
            if (slug === null || isFixedOrgSource(loaded)) return
            const world = { tenants, organizations, singleTenant: singleTenantOf(loaded) }
            const problem = operatorTeamProblem(slug, world)
            if (problem !== null) throw new Error(problem)
        },
        'the operator team has a seed person with standing in it': async ({ appDir }) => {
            const slug = operatorOrgSlug()
            if (slug === null || isFixedOrgSource(await paramsOf(appDir))) return
            const problem = operatorProblem(slug, { tenants, organizations }, people)
            if (problem !== null) throw new Error(problem)
        },
    },
}

const SLUG_FILE = 'staffOrgSlug (src/app-config/abilities.ts)'
const SEED = 'the seed (src/app-config/seed.ts, or the world it re-exports)'
const NO_OPERATORS =
    'An app with no operators says so, export const staffOrgSlug = null, and this check then passes. Opting out of the ' +
    "check (optOut: { 'operator-team': '<why>' }) is not that: a slug left here makes operators of whichever customer's " +
    'team takes it.'

interface ParamsModule {
    params?: { auth?: { orgSource?: unknown; tenancy?: unknown; tenantSlug?: unknown } }
}

/** The app's `config/params.ts`, or nothing for an app with no such file. */
async function paramsOf(appDir: string): Promise<ParamsModule> {
    const file = path.join(appDir, 'config/params.ts')
    return existsSync(file) ? ((await import(/* @vite-ignore */ file)) as ParamsModule) : {}
}

/** Whether `params.auth.orgSource` is `fixed`: absent or anything else is the provider's. */
export function isFixedOrgSource(loaded: ParamsModule): boolean {
    return loaded.params?.auth?.orgSource === 'fixed'
}

/** The one tenant a single tenancy serves, or null for a multi tenancy. */
export function singleTenantOf(loaded: ParamsModule): string | null {
    const auth = loaded.params?.auth
    return auth?.tenancy === 'single' && typeof auth.tenantSlug === 'string' ? auth.tenantSlug : null
}

interface SeedTeams {
    tenants: readonly SeedTenant[]
    organizations: readonly SeedOrg[]
}

/** The tenant of the team of `slug` the seeder binds: the first one whose tenant the seed has. */
function operatorTenant(slug: string, world: SeedTeams): string | undefined {
    const seeded = new Set(world.tenants.map((tenant) => tenant.slug))
    return world.organizations.find((org) => org.slug === slug && seeded.has(org.tenantSlug))?.tenantSlug
}

/** Why no team of the seed can be the operator team, or null when one can. */
export function operatorTeamProblem(slug: string, world: SeedTeams & { singleTenant: string | null }): string | null {
    const tenant = operatorTenant(slug, world)
    if (tenant === undefined) {
        const orphan = world.organizations.find((org) => org.slug === slug)
        if (orphan) {
            return (
                `The team '${slug}', which ${SLUG_FILE} names, is in the tenant '${orphan.tenantSlug}', which ${SEED} ` +
                `does not have in its tenants, so the team is never made and the app has no operators. ${NO_OPERATORS}`
            )
        }
        const named = [...new Set(world.organizations.map((org) => org.slug))].join(', ') || 'none'
        return (
            `${SLUG_FILE} is '${slug}', which names no team of ${SEED}, so the app has no operators. If that is ` +
            `your operators' organization, add a team of that slug to the seed's organizations with a person in it; ` +
            `if not, name your operators' team there (the seed's teams: ${named}). Never a customer's team: everyone ` +
            `with standing in it would manage everything in its tenant. ${NO_OPERATORS}`
        )
    }
    const served = world.tenants.some((t) => t.slug === world.singleTenant) ? world.singleTenant : null
    if (served !== null && tenant !== served) {
        return (
            `The team '${slug}', which ${SLUG_FILE} names, is in the tenant '${tenant}' in ${SEED}, but ` +
            `config/params.ts serves the tenant '${served}' alone (auth.tenancy 'single'), so nobody can ` +
            `act in it and the app has no operators. Put the operators' team in '${served}', listed ` +
            `before any other tenant's team of that slug. ${NO_OPERATORS}`
        )
    }
    return null
}

/**
 * Why the operator team, if the seed has one, holds no operator, or null. A person is in the team of that slug in their
 * own tenant only, and is an operator there with any role but `none`.
 */
export function operatorProblem(slug: string, world: SeedTeams, seeded: readonly SeedPerson[]): string | null {
    const tenant = operatorTenant(slug, world)
    // No such team is the other test's to report.
    if (tenant === undefined) return null
    const operates = seeded.some(
        (person) =>
            person.tenantSlug === tenant && person.memberships.some((m) => m.orgSlug === slug && hasStanding(m.role)),
    )
    if (operates) return null
    const twins = world.organizations.filter((org) => org.slug === slug).length > 1
    return (
        `The team '${slug}', which ${SLUG_FILE} names, has nobody with standing in ${SEED}, so the app has no ` +
        `operators. Give a person of the tenant '${tenant}' a membership there, { orgSlug: '${slug}', role: 'admin' }.` +
        (twins
            ? ` Other tenants' teams of that slug do not count: the simulated world binds the first one the seed lists.`
            : '') +
        ` ${NO_OPERATORS}`
    )
}
