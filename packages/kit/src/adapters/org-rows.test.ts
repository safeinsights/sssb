import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbPort } from '../ports/db'

/**
 * The org rows as the configured auth port reads them: a server render reads each binding once, however many layouts
 * and pages ask (React's `cache` is simulated here: inside `render.scope` a cached function answers once per scope).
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
const lookups = vi.hoisted(() => ({ calls: 0, fail: false }))
vi.mock('../db/org-lookup', () => ({
    orgNameForSlugs: async () => null,
    orgBindingsForSlugs: async (_db: unknown, orgSlugs: readonly string[]) => {
        lookups.calls += 1
        if (lookups.fail) throw new Error('database down')
        return orgSlugs.map((slug) => ({ id: `row-${slug}`, tenantId: 't', slug, providerOrgId: `org_${slug}` }))
    },
}))

beforeEach(() => {
    render.scope = null
    lookups.calls = 0
    lookups.fail = false
})

describe('the org rows, read for the configured auth port', () => {
    it('reads a binding once per server render, and again in the next', async () => {
        const { orgRowsOf } = await import('./org-rows')
        const rows = orgRowsOf({} as DbPort)
        render.scope = new Map()
        await Promise.all([rows.bindings(['depot'], 'harbor'), rows.bindings(['depot'], 'harbor')])
        await rows.bindings(['depot'], 'harbor')
        expect(lookups.calls).toBe(1)
        // another question is another read
        await rows.bindings(['depot'], undefined)
        await rows.bindings(['annex', 'depot'], 'harbor')
        expect(lookups.calls).toBe(3)
        render.scope = new Map()
        await rows.bindings(['depot'], 'harbor')
        expect(lookups.calls).toBe(4)
    })

    it('reads again in the same render once the simulated world has changed (safeinsights/sssb#1260)', async () => {
        const { orgRowsOf } = await import('./org-rows')
        const { leaveWorld } = await import('./world-epoch')
        const rows = orgRowsOf({} as DbPort)
        render.scope = new Map()
        await rows.bindings(['depot'], 'harbor')
        // A Simulator reset between two reads of one render: the first row's ids went with its world.
        leaveWorld()
        await rows.bindings(['depot'], 'harbor')
        await rows.bindings(['depot'], 'harbor')
        expect(lookups.calls).toBe(2)
    })

    it('shares nothing outside a render, and forgets a failed read', async () => {
        const { orgRowsOf } = await import('./org-rows')
        const rows = orgRowsOf({} as DbPort)
        await rows.bindings(['depot'], 'harbor')
        await rows.bindings(['depot'], 'harbor')
        expect(lookups.calls).toBe(2)
        render.scope = new Map()
        lookups.fail = true
        await expect(rows.bindings(['depot'], 'harbor')).rejects.toThrow('database down')
        lookups.fail = false
        expect(await rows.bindings(['depot'], 'harbor')).toHaveLength(1)
        expect(lookups.calls).toBe(4)
    })
})
