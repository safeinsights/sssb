import { existsSync } from 'node:fs'
import path from 'node:path'
import { staffOrgSlug } from '@sssb/app-config/abilities'
import { organizations, people } from '@sssb/app-config/seed'
import { hasStanding } from '../../core/roles'
import type { SeedOrg, SeedPerson } from '../../seed/contracts'
import type { CheckImpl } from './types'

/**
 * `operator-team`: the team `staffOrgSlug` names is in the app's seed, with somebody in it (safeinsights/sssb#1335).
 * The operators are the people with standing in the team of that slug, so a slug that names no team, or a team nobody
 * holds a role in, is an app with no operators, and nothing else says so: the slug is only ever compared with the
 * session's. The seed is what the check can read of the app's teams (a deployment's are the identity provider's), and
 * it is the world the app is developed and tested in. Teams of that slug in several tenants are each an operator team,
 * of its own tenant.
 *
 * Under a fixed org source (`params.auth.orgSource`) there are no operators: everyone is placed in one home org with
 * the role `none` or `restricted`, and `fixedOrgProblem` refuses the pairing that would make them operators. So the
 * check passes there, whatever the slug names. An app that wants no operator team under the provider's organizations
 * opts out with its reason.
 */
export const operatorTeam: CheckImpl = {
    tests: {
        'staffOrgSlug names a team of the seed': async ({ appDir }) => {
            if (await hasFixedOrgSource(appDir)) return
            const problem = operatorTeamProblem(staffOrgSlug, organizations)
            if (problem !== null) throw new Error(problem)
        },
        'the operator team has a seed person with standing in it': async ({ appDir }) => {
            if (await hasFixedOrgSource(appDir)) return
            const problem = operatorProblem(staffOrgSlug, organizations, people)
            if (problem !== null) throw new Error(problem)
        },
    },
}

const SLUG_FILE = 'staffOrgSlug (src/app-config/abilities.ts)'
const SEED = 'the seed (src/app-config/seed.ts, or the world it re-exports)'
const OPT_OUT = "An app that wants no operator team opts out with its reason: optOut: { 'operator-team': '<why>' }."

/** Whether the app's `config/params.ts` declares a fixed org source. An app with no such file has the provider's. */
async function hasFixedOrgSource(appDir: string): Promise<boolean> {
    const file = path.join(appDir, 'config/params.ts')
    if (!existsSync(file)) return false
    return isFixedOrgSource((await import(/* @vite-ignore */ file)) as ParamsModule)
}

interface ParamsModule {
    params?: { auth?: { orgSource?: unknown } }
}

/** Whether `params.auth.orgSource` is `fixed`: absent or anything else is the provider's. */
export function isFixedOrgSource(loaded: ParamsModule): boolean {
    return loaded.params?.auth?.orgSource === 'fixed'
}

/** Why no team of the seed is the operator team, or null when one is. */
export function operatorTeamProblem(slug: string, orgs: readonly SeedOrg[]): string | null {
    if (orgs.some((org) => org.slug === slug)) return null
    const named = [...new Set(orgs.map((org) => org.slug))].join(', ') || 'none'
    return (
        `${SLUG_FILE} is '${slug}', which names no team of ${SEED}, so the app has no operators. Name your operators' ` +
        `team there (the seed's teams: ${named}), or add a team of that slug to the seed's organizations with a person ` +
        `in it. ${OPT_OUT}`
    )
}

/**
 * Why the operator team, if the seed has one, holds no operator, or null. A person is in the team of that slug in their
 * own tenant only, and is an operator there with any role but `none`.
 */
export function operatorProblem(slug: string, orgs: readonly SeedOrg[], seeded: readonly SeedPerson[]): string | null {
    const tenants = new Set(orgs.filter((org) => org.slug === slug).map((org) => org.tenantSlug))
    // No such team is the other test's to report.
    if (tenants.size === 0) return null
    const operates = seeded.some(
        (person) =>
            tenants.has(person.tenantSlug) && person.memberships.some((m) => m.orgSlug === slug && hasStanding(m.role)),
    )
    if (operates) return null
    return (
        `The team '${slug}', which ${SLUG_FILE} names, has nobody with standing in ${SEED}, so the app has no ` +
        `operators. Give a person of its tenant (${[...tenants].join(', ')}) a membership there, ` +
        `{ orgSlug: '${slug}', role: 'admin' }. ${OPT_OUT}`
    )
}
