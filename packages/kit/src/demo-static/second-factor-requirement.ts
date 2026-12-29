import { hasStanding } from '../core/roles'
import type { SecondFactorPerson } from '../ports/auth'

/**
 * The static demo's twin of the auth port's required second factor (`params.auth.secondFactor`; the rule itself is
 * `configuredAuth`'s, ../adapters/configured-auth.ts): whether a person's session must have passed one. Presentation
 * only, since there is no server here to refuse anything. PURE (ADR-0006).
 */

/**
 * The twin of `params.auth.secondFactor`: nobody (the default), everybody, or the people a scope covers. `people` is
 * the twin of the app's `secondFactorRequiredFor`, asked about each of the person's teams; anything but `false`
 * requires one, so a rule that forgets to answer requires one.
 */
export type DemoSecondFactorRequirement =
    | 'off'
    | 'all'
    | {
          some: {
              orgs?: readonly string[]
              roles?: readonly string[]
              people?: (person: SecondFactorPerson) => boolean | undefined
          }
      }

/**
 * Whether `required` covers the person, read as the server reads it: under `some` a person any of whose teams matches a
 * scope is covered in every team, and standing in the operator org, which reaches every team, always covers them.
 */
export function demoRequiresSecondFactor(
    required: DemoSecondFactorRequirement,
    person: {
        id: string
        tenantSlug: string
        memberships: readonly { orgSlug: string; role: SecondFactorPerson['role'] }[]
    },
    /** The operator team's slug, or null in an app with no operators. */
    operatorOrgSlug: string | null,
): boolean {
    if (required === 'off') return false
    if (required === 'all') return true
    const { orgs = [], roles = [], people } = required.some
    return person.memberships.some(
        ({ orgSlug, role }) =>
            (operatorOrgSlug !== null && orgSlug === operatorOrgSlug && hasStanding(role)) ||
            orgs.includes(orgSlug) ||
            roles.includes(role) ||
            (people !== undefined &&
                people({ userId: person.id, tenantSlug: person.tenantSlug, orgSlug, role }) !== false),
    )
}
