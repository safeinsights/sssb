import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbPort } from '../ports/db'

/**
 * The app's rule for which people need a second factor (`secondFactorRequiredFor` on its abilities seam), as the
 * configured port is handed it: found when the seam exports a function, asked once per server render for each person and
 * placement (React's `cache` is simulated here, as ./org-rows.test.ts does), and read so that anything but `false`
 * requires one.
 */
const render = vi.hoisted(() => ({ scope: null as Map<unknown, unknown> | null }))
vi.mock('react', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react')>()),
    cache:
        <T>(fn: () => T) =>
        (): T => {
            const scope = render.scope
            if (!scope) return fn()
            if (!scope.has(fn)) scope.set(fn, fn())
            return scope.get(fn) as T
        },
}))
const seam = vi.hoisted(() => ({ rule: undefined as unknown }))
vi.mock('@sssb/app-config/abilities', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    get secondFactorRequiredFor() {
        return seam.rule
    },
}))

const LEAD = { userId: 'fixture-lead', tenantSlug: 'harbor', orgSlug: 'depot', role: 'member' } as const
const DB = { marker: 'db' } as unknown as DbPort

beforeEach(() => {
    render.scope = null
    seam.rule = undefined
})

describe("the app's second-factor rule", () => {
    it('is none when the seam exports none, or exports something that is not a function', async () => {
        const { appSecondFactorRule, secondFactorRuleOver } = await import('./second-factor-rule')
        expect(appSecondFactorRule()).toBeUndefined()
        expect(secondFactorRuleOver(DB)).toBeUndefined()
        seam.rule = ['fixture-lead']
        expect(appSecondFactorRule()).toBeUndefined()
    })

    it('is asked with the person and the database, and anything but false requires one', async () => {
        const { secondFactorRuleOver } = await import('./second-factor-rule')
        const rule = vi.fn(async (person: { userId: string }) => person.userId === 'fixture-lead')
        seam.rule = rule
        const requiredFor = secondFactorRuleOver(DB)!
        expect(await requiredFor(LEAD)).toBe(true)
        expect(rule).toHaveBeenCalledWith(LEAD, { db: DB })
        expect(await requiredFor({ ...LEAD, userId: 'fixture-hand' })).toBe(false)
        rule.mockResolvedValue(undefined as unknown as boolean)
        expect(await requiredFor(LEAD)).toBe(true)
        seam.rule = () => 'yes'
        expect(await secondFactorRuleOver(DB)!(LEAD)).toBe(true)
    })

    it('is asked once per render for each person and placement, again in the next, and again after a failure', async () => {
        const { secondFactorRuleOver } = await import('./second-factor-rule')
        const rule = vi.fn(async () => true)
        seam.rule = rule
        const requiredFor = secondFactorRuleOver(DB)!
        render.scope = new Map()
        await Promise.all([requiredFor(LEAD), requiredFor(LEAD)])
        expect(rule).toHaveBeenCalledTimes(1)
        await requiredFor({ ...LEAD, orgSlug: 'annex' })
        expect(rule).toHaveBeenCalledTimes(2)
        render.scope = new Map()
        await requiredFor(LEAD)
        expect(rule).toHaveBeenCalledTimes(3)
        rule.mockRejectedValueOnce(new Error('database down'))
        render.scope = new Map()
        await expect(requiredFor(LEAD)).rejects.toThrow('database down')
        expect(await requiredFor(LEAD)).toBe(true)
        // Outside a render nothing is shared.
        render.scope = null
        await requiredFor(LEAD)
        await requiredFor(LEAD)
        expect(rule).toHaveBeenCalledTimes(7)
    })
})
