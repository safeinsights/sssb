/**
 * How an org row is bound to the identity provider's organization (safeinsights/sssb#438): by the provider's id,
 * never by the slug the provider's organization happens to hold. Pure, so the fake, the seed and the port wrapper
 * share one reading.
 */

/**
 * The provider's id for a seeded org in a simulated world: stable, derived from its slug (a seed's slugs are unique
 * across its tenants), and shaped unlike any real provider's. The seed binds each seeded row to it, and the fake
 * identity provider reports it for the org, so a simulated world runs the same check as a deployment.
 */
export function simulatedProviderOrgId(orgSlug: string): string {
    return `org_sim_${orgSlug}`
}

/**
 * Whether the provider organization `providerOrgId` stands for an org row bound to `bound`: both present, non-empty,
 * and equal. A row with no id (unbound) and a provider org the provider gave no id for both answer false, so neither
 * ever gives standing.
 */
export function bindingHolds(bound: string | null | undefined, providerOrgId: string | null | undefined): boolean {
    return typeof bound === 'string' && bound !== '' && typeof providerOrgId === 'string' && bound === providerOrgId
}
