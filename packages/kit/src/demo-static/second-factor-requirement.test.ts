import { describe, expect, it } from 'vitest'
import { demoRequiresSecondFactor, type DemoSecondFactorRequirement } from './second-factor-requirement'

/** The scopes as the auth port reads them (../adapters/configured-auth.ts): any scope, over any team of the person's. */
const person = {
    id: 'p1',
    tenantSlug: 't1',
    memberships: [
        { orgSlug: 'depot', role: 'member' as const },
        { orgSlug: 'annex', role: 'admin' as const },
    ],
}
const covers = (required: DemoSecondFactorRequirement, who: Parameters<typeof demoRequiresSecondFactor>[1] = person) =>
    demoRequiresSecondFactor(required, who, 'steward')

describe('demoRequiresSecondFactor', () => {
    it('covers nobody when off, and everybody under all', () => {
        expect(covers('off')).toBe(false)
        expect(covers('all')).toBe(true)
    })

    it('covers a person in every team of theirs once any scope matches any of them', () => {
        expect(covers({ some: { orgs: ['annex'] } })).toBe(true)
        expect(covers({ some: { roles: ['admin'] } })).toBe(true)
        expect(covers({ some: { orgs: ['wharf'], roles: ['viewer'] } })).toBe(false)
        expect(covers({ some: {} })).toBe(false)
    })

    it('always covers standing in the operator org, and nothing less than standing', () => {
        const operator = (role: 'member' | 'none') => ({ ...person, memberships: [{ orgSlug: 'steward', role }] })
        expect(covers({ some: { orgs: ['wharf'] } }, operator('member'))).toBe(true)
        expect(covers({ some: { orgs: ['wharf'] } }, operator('none'))).toBe(false)
    })

    it('covers no one by the operator org in an app that has none, a membership that names no team included', () => {
        for (const orgSlug of ['steward', '', null]) {
            const admin = { ...person, memberships: [{ orgSlug: orgSlug as string, role: 'admin' as const }] }
            expect(demoRequiresSecondFactor({ some: { orgs: ['wharf'] } }, admin, null), String(orgSlug)).toBe(false)
        }
    })

    it("asks the app's own rule about each team, and requires one for anything but false", () => {
        const asked: string[] = []
        const rule = (answer: boolean | undefined) => ({
            some: {
                people: ({ userId, tenantSlug, orgSlug }: { userId: string; tenantSlug: string; orgSlug: string }) => {
                    asked.push(`${userId} ${tenantSlug} ${orgSlug}`)
                    return answer
                },
            },
        })
        expect(covers(rule(false))).toBe(false)
        expect(asked).toEqual(['p1 t1 depot', 'p1 t1 annex'])
        expect(covers(rule(true))).toBe(true)
        expect(covers(rule(undefined))).toBe(true)
    })
})
