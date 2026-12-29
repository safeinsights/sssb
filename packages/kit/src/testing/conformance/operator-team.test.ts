import { describe, expect, it } from 'vitest'
import type { SeedOrg, SeedPerson, SeedTenant } from '../../seed/contracts'
import { isFixedOrgSource, operatorProblem, operatorTeamProblem, singleTenantOf } from './operator-team'

const TENANTS: SeedTenant[] = [
    { slug: 'harbor', name: 'Harbor' },
    { slug: 'lakeside', name: 'Lakeside' },
]

const ORGS: SeedOrg[] = [
    { slug: 'depot', name: 'Depot', tenantSlug: 'harbor' },
    { slug: 'steward', name: 'Steward', tenantSlug: 'harbor' },
    { slug: 'steward', name: 'Steward', tenantSlug: 'lakeside' },
]

const person = (tenantSlug: string, memberships: SeedPerson['memberships']): SeedPerson => ({
    id: 'fixture-someone',
    name: 'Someone',
    email: 'someone@example.test',
    locale: 'en',
    tenantSlug,
    memberships,
    restricted: false,
})

const WORLD = { tenants: TENANTS, organizations: ORGS }
const MULTI = { ...WORLD, singleTenant: null }

// Each app's own conformance suite runs the check over its seam and seed; these cover its judgement.
describe('the operator-team check', () => {
    it('passes a slug that names a team, in one tenant or two', () => {
        expect(operatorTeamProblem('depot', MULTI)).toBeNull()
        expect(operatorTeamProblem('steward', MULTI)).toBeNull()
    })

    it('fails a slug that names no team, naming the file, the teams there are and the way out', () => {
        const problem = operatorTeamProblem('nowhere', MULTI)
        expect(problem).toMatch(/staffOrgSlug \(src\/app-config\/abilities\.ts\) is 'nowhere'/)
        expect(problem).toMatch(/the seed's teams: depot, steward\)/)
        // The way out is the seam's null, not an opt-out, which leaves the slug live (safeinsights/sssb#1373).
        expect(problem).toMatch(/export const staffOrgSlug = null, and this check then passes/)
        expect(problem).toMatch(/Opting out of the check .* is not that/)
    })

    it('fails a team whose tenant the seed lacks, which the seeder never makes', () => {
        const gone = { ...MULTI, tenants: [{ slug: 'quay', name: 'Quay' }] }
        expect(operatorTeamProblem('steward', gone)).toMatch(/in the tenant 'harbor', which the seed .* does not have/)
    })

    it("fails a team outside a single tenancy's tenant", () => {
        expect(operatorTeamProblem('steward', { ...WORLD, singleTenant: 'harbor' })).toBeNull()
        expect(operatorTeamProblem('depot', { ...WORLD, singleTenant: 'lakeside' })).toMatch(
            /serves the tenant 'lakeside' alone/,
        )
    })

    it("passes a single tenancy whose tenant the seed does not have, as a demo seed's", () => {
        expect(operatorTeamProblem('depot', { ...WORLD, singleTenant: 'quay' })).toBeNull()
    })

    it('passes a team with a person who has standing in it', () => {
        for (const role of ['admin', 'member', 'restricted'] as const) {
            const seeded = [person('harbor', [{ orgSlug: 'steward', role }])]
            expect(operatorProblem('steward', WORLD, seeded), role).toBeNull()
        }
    })

    it('fails a team with nobody in it, naming the file and the membership to add', () => {
        const problem = operatorProblem('steward', WORLD, [person('harbor', [{ orgSlug: 'depot', role: 'admin' }])])
        expect(problem).toMatch(/'steward', which staffOrgSlug \(src\/app-config\/abilities\.ts\) names, has nobody/)
        expect(problem).toMatch(/\{ orgSlug: 'steward', role: 'admin' \}/)
    })

    it('counts no one without standing, nor anyone in a later team of the slug, which nobody is bound to', () => {
        const none = person('harbor', [{ orgSlug: 'steward', role: 'none' }])
        expect(operatorProblem('steward', WORLD, [none])).not.toBeNull()
        const twin = person('lakeside', [{ orgSlug: 'steward', role: 'admin' }])
        expect(operatorProblem('steward', WORLD, [twin])).toMatch(/binds the first one the seed lists/)
    })

    it("leaves a team that is not there to the other test's message", () => {
        expect(operatorProblem('nowhere', WORLD, [])).toBeNull()
    })

    it('takes a fixed org source and a single tenancy from the params, and nothing else as either', () => {
        expect(isFixedOrgSource({ params: { auth: { orgSource: 'fixed' } } })).toBe(true)
        expect(isFixedOrgSource({ params: { auth: { orgSource: 'provider' } } })).toBe(false)
        expect(isFixedOrgSource({})).toBe(false)
        expect(singleTenantOf({ params: { auth: { tenancy: 'single', tenantSlug: 'harbor' } } })).toBe('harbor')
        expect(singleTenantOf({ params: { auth: { tenancy: 'multi', tenantSlug: 'harbor' } } })).toBeNull()
        expect(singleTenantOf({})).toBeNull()
    })
})
