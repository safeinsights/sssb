import { staffOrgSlug } from '@sssb/app-config/abilities'

/**
 * THE OPERATOR TEAM, as the app's abilities seam declares it: `staffOrgSlug` is the slug of the team whose people may
 * manage everything in its tenant while they act in it, or `null` for an app with no operators (safeinsights/sssb#1373).
 * Every reader in the kit asks here and none compares the seam's value itself, so what `null` means is decided once:
 * no team matches it, not even a session that names no team. `operator-org.test.ts` holds that this is the only reader.
 *
 * Pure TypeScript: the server, the client screens and the static demo all read it. The seam is read on each call, never
 * as this module loads, so an app's seam may import a kit module that reaches this one.
 */

/** What makes a declared `staffOrgSlug` unusable, or null when it is a slug or `null`. */
function declarationProblem(declared: unknown): string | null {
    if (declared === null) return null
    if (typeof declared === 'string' && declared.trim() !== '') return null
    return (
        `staffOrgSlug (src/app-config/abilities.ts) is ${typeof declared === 'string' ? 'an empty string' : String(declared)}, ` +
        "which names no team. Name your operators' team, or set it to null for an app with no operators"
    )
}

/**
 * The slug of the operator team, or `null` when the app has no operators.
 *
 * @throws Error when the seam declares anything else, an empty string among them: a session in no team names its team
 *   `''`, so an empty slug is refused rather than read as "none". The auth port reads this as it is built, which
 *   `next build` does in real mode, so such an app does not build for a deployment, and its simulated world answers pages and API routes with a 500.
 */
export function operatorOrgSlug(): string | null {
    const declared: unknown = staffOrgSlug
    const problem = declarationProblem(declared)
    if (problem !== null) throw new Error(problem)
    return declared as string | null
}

/** Whether `orgSlug` is the operator team's. Never with no operators, nor for a missing or empty slug. */
export function isOperatorOrg(orgSlug: string | null | undefined): boolean {
    const operators = operatorOrgSlug()
    return operators !== null && orgSlug === operators
}
