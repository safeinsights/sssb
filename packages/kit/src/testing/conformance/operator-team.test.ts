import { describe, expect, it } from 'vitest'
import type { SeedOrg, SeedPerson } from '../../seed/contracts'
import { isFixedOrgSource, operatorProblem, operatorTeamProblem } from './operator-team'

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

// Each app's own conformance suite runs the check over its seam and seed; these cover its judgement.
describe('the operator-team check', () => {
    it('passes a slug that names a team, in one tenant or two', () => {
        expect(operatorTeamProblem('depot', ORGS)).toBeNull()
        expect(operatorTeamProblem('steward', ORGS)).toBeNull()
    })

    it('fails a slug that names no team, naming the file, the teams there are and the way out', () => {
        const problem = operatorTeamProblem('nowhere', ORGS)
        expect(problem).toMatch(/staffOrgSlug \(src\/app-config\/abilities\.ts\) is 'nowhere'/)
        expect(problem).toMatch(/the seed's teams: depot, steward\)/)
        expect(problem).toMatch(/optOut: \{ 'operator-team':/)
    })

    it('passes a team with a person who has standing in it, in any tenant that has one', () => {
        for (const role of ['admin', 'member', 'restricted'] as const) {
            const seeded = [person('lakeside', [{ orgSlug: 'steward', role }])]
            expect(operatorProblem('steward', ORGS, seeded), role).toBeNull()
        }
    })

    it('fails a team with nobody in it, naming the file and the membership to add', () => {
        const problem = operatorProblem('steward', ORGS, [person('harbor', [{ orgSlug: 'depot', role: 'admin' }])])
        expect(problem).toMatch(/'steward', which staffOrgSlug \(src\/app-config\/abilities\.ts\) names, has nobody/)
        expect(problem).toMatch(/\{ orgSlug: 'steward', role: 'admin' \}/)
    })

    it('counts no one without standing, nor a membership from a tenant that has no such team', () => {
        const none = person('harbor', [{ orgSlug: 'steward', role: 'none' }])
        expect(operatorProblem('steward', ORGS, [none])).not.toBeNull()
        const elsewhere = person('elsewhere', [{ orgSlug: 'steward', role: 'admin' }])
        expect(operatorProblem('steward', ORGS, [elsewhere])).not.toBeNull()
    })

    it("leaves a team that is not there to the other test's message", () => {
        expect(operatorProblem('nowhere', ORGS, [])).toBeNull()
    })

    it('takes a fixed org source from the params, and nothing else as one', () => {
        expect(isFixedOrgSource({ params: { auth: { orgSource: 'fixed' } } })).toBe(true)
        expect(isFixedOrgSource({ params: { auth: { orgSource: 'provider' } } })).toBe(false)
        expect(isFixedOrgSource({ params: {} })).toBe(false)
        expect(isFixedOrgSource({})).toBe(false)
    })
})
