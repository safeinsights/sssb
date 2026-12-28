import { describe, expect, test } from 'vitest'
import {
    beforeDeadline,
    drainFairly,
    listingLimit,
    resolveDrainBudget,
    runRoundRobin,
    type TenantQueue,
    shuffled,
} from './drain-budget'

/** A queue of `count` rows for `tenantId`, ids `<tenant>-<n>`. */
function queue(tenantId: string, count: number): TenantQueue<string> {
    return { tenantId, rows: Array.from({ length: count }, (_, i) => `${tenantId}-${i}`) }
}

/** Runs the turns and returns the rows started, in order, with what was left. */
async function started(queues: TenantQueue<string>[], budget: Parameters<typeof runRoundRobin>[1]) {
    const rows: string[] = []
    const left = await runRoundRobin(queues, budget, async (row) => {
        rows.push(row)
    })
    return { rows, left }
}

/** A seeded generator in [0, 1) (mulberry32), so a run of ticks is the same on every machine. */
function seeded(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const NONE = Number.POSITIVE_INFINITY

describe('runRoundRobin', () => {
    test('takes one row from each tenant in turn, so a long backlog cannot go first', async () => {
        const { rows, left } = await started([queue('a', 4), queue('b', 2), queue('c', 1)], {
            maxItems: NONE,
            deadline: NONE,
        })
        expect(rows).toEqual(['a-0', 'b-0', 'c-0', 'a-1', 'b-1', 'a-2', 'a-3'])
        expect(left).toEqual({ deferred: 0, stoppedBy: null })
    })

    test('stops at maxItems and says how many listed rows it left', async () => {
        const { rows, left } = await started([queue('a', 50), queue('b', 3)], { maxItems: 4, deadline: NONE })
        expect(rows).toEqual(['a-0', 'b-0', 'a-1', 'b-1'])
        expect(left).toEqual({ deferred: 49, stoppedBy: 'items' })
    })

    test('a budget that exactly fits the rows stops for no reason', async () => {
        const { left } = await started([queue('a', 2), queue('b', 2)], { maxItems: 4, deadline: NONE })
        expect(left).toEqual({ deferred: 0, stoppedBy: null })
    })

    test('starts nothing once its deadline has passed, and finishes what it started', async () => {
        // Each row takes 10 seconds of the clock: a slow endpoint.
        let now = 0
        const rows: string[] = []
        const left = await runRoundRobin(
            [queue('slow', 10), queue('quick', 2)],
            { maxItems: NONE, deadline: 25_000, clock: () => now },
            async (row) => {
                rows.push(row)
                now += 10_000
            },
        )
        // Started at 0, 10 and 20 seconds; at 30 the deadline had passed.
        expect(rows).toEqual(['slow-0', 'quick-0', 'slow-1'])
        expect(left).toEqual({ deferred: 9, stoppedBy: 'time' })
    })

    test('with nothing due it reports nothing left', async () => {
        expect(await started([], { maxItems: 1, deadline: NONE })).toEqual({
            rows: [],
            left: { deferred: 0, stoppedBy: null },
        })
    })
})

describe('shuffled', () => {
    const budget = (random: () => number) => ({ maxItems: 1, deadline: NONE, random })
    const id = (t: { id: string }) => t.id

    test('is a permutation, the same one for the same draws whatever order the items came in', () => {
        const a = shuffled([{ id: 'c' }, { id: 'a' }, { id: 'b' }], budget(seeded(1)), id).map(id)
        const b = shuffled([{ id: 'b' }, { id: 'c' }, { id: 'a' }], budget(seeded(1)), id).map(id)
        expect([...a].sort()).toEqual(['a', 'b', 'c'])
        expect(a).toEqual(b)
        expect(shuffled([], budget(seeded(1)), id)).toEqual([])
    })

    test('stays a permutation when a generator strays outside [0, 1)', () => {
        for (const draw of [1, -0.5, 2]) {
            const out = shuffled(
                [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
                budget(() => draw),
                id,
            ).map(id)
            expect([...out].sort()).toEqual(['a', 'b', 'c'])
        }
    })

    test('puts every item first equally often, wherever its id falls among the others', () => {
        const firsts: Record<string, number> = {}
        const random = seeded(7)
        const items = ['a', 'b', 'c', 'd', 'e'].map((x) => ({ id: x }))
        for (let i = 0; i < 5000; i++) {
            const first = shuffled(items, budget(random), id)[0]!.id
            firsts[first] = (firsts[first] ?? 0) + 1
        }
        for (const x of ['a', 'b', 'c', 'd', 'e']) expect(firsts[x]).toBeGreaterThan(850) // 1000 expected
    })
})

describe('drainFairly', () => {
    test('takes a tenant’s lanes in turn, whatever the shuffle, and other tenants in turn with it', async () => {
        const rows: Record<string, string[]> = {
            a: [...Array.from({ length: 9 }, (_, i) => `busy-${i}`), 'quiet-0', 'other-0', 'other-1'],
            b: ['alone-0', 'alone-1'],
        }
        const firsts = new Set<string>()
        for (let seed = 1; seed <= 40; seed++) {
            const ran: { tenant: string; lane: string }[] = []
            await drainFairly(
                [{ id: 'a' }, { id: 'b' }],
                { maxItems: 100, deadline: NONE, random: seeded(seed) },
                async (tenantId) => rows[tenantId]!,
                (row) => row,
                async (row, tenant) => void ran.push({ tenant, lane: row.split('-')[0]! }),
                (row) => row.split('-')[0]!,
            )
            expect(ran).toHaveLength(14)
            const lanes = ran.filter((r) => r.tenant === 'a').map((r) => r.lane)
            firsts.add(lanes[0]!)
            expect([...lanes.slice(0, 3)].sort()).toEqual(['busy', 'other', 'quiet'])
            expect([...lanes.slice(3, 5)].sort()).toEqual(['busy', 'other'])
            // The lanes do not cost another tenant its turns.
            expect(ran.slice(0, 4).filter((r) => r.tenant === 'b')).toHaveLength(2)
        }
        expect(firsts, 'no lane always goes first').toEqual(new Set(['busy', 'other', 'quiet']))
    })

    test('within a lane the rows are shuffled, so one that fails and stays due does not go first every tick', async () => {
        const first = new Set<string>()
        for (let seed = 1; seed <= 40; seed++) {
            const ran: string[] = []
            await drainFairly(
                [{ id: 'a' }],
                { maxItems: 100, deadline: NONE, random: seeded(seed) },
                async () => ['stuck', 'next', 'last'],
                (row) => row,
                async (row) => void ran.push(row),
                () => 'one lane',
            )
            expect([...ran].sort()).toEqual(['last', 'next', 'stuck'])
            first.add(ran[0]!)
        }
        expect(first.size).toBe(3)
    })

    test('stops listing at its share of the window, and runs what it listed in the rest', async () => {
        let now = 0
        const listed: string[] = []
        const ran: string[] = []
        const left = await drainFairly(
            [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
            { maxItems: NONE, deadline: 4, clock: () => now, random: seeded(3) },
            async (tenantId) => {
                listed.push(tenantId)
                now += 1 // each listing query takes a tick of the clock
                return [`${tenantId}-0`]
            },
            (row) => row,
            async (row) => {
                ran.push(row)
                now += 1
            },
        )
        // Listed at 0 and 1; at 2 half the window had passed, so the third tenant was never queried. The two rows run
        // at 2 and 3; at 4 the deadline had passed.
        expect(listed).toHaveLength(2)
        expect(ran).toEqual(listed.map((t) => `${t}-0`))
        expect(left).toEqual({ deferred: 0, stoppedBy: 'time' })
    })

    test('past a tenant count its window cannot list, a drain still starts work every tick (the review cliff)', async () => {
        // The shape that started nothing before the listing had a share: 1,000 tenants, each listing 5 ms, a drain
        // beginning 2 s into a 6 s window (the schedules', after the sweep's), and each started row 50 ms.
        let now = 2_000
        let listed = 0
        let ran = 0
        const tenants = Array.from({ length: 1_000 }, (_, i) => ({ id: `t${String(i).padStart(4, '0')}` }))
        const left = await drainFairly(
            tenants,
            { maxItems: 100, deadline: 6_000, clock: () => now, random: seeded(5) },
            async () => {
                listed += 1
                now += 5
                return ['row']
            },
            (row) => row,
            async () => {
                ran += 1
                now += 50
            },
        )
        expect(listed).toBe(400) // 2 s of the 4 left, at 5 ms each
        expect(ran).toBe(40) // the other 2 s, at 50 ms each
        expect(left.stoppedBy).toBe('time')
    })

    test('a pass that runs out of listed rows early lists on, so a mid-sized drain reaches every tenant', async () => {
        // The review's probe: 100 tenants at 10 ms a listing, one due row each at 1 ms, a 1,500 ms window. A single
        // pass would list 75 by its half and finish at 825 ms with the other 25 never listed.
        let now = 0
        let listed = 0
        let ran = 0
        const tenants = Array.from({ length: 100 }, (_, i) => ({ id: `t${String(i).padStart(3, '0')}` }))
        const left = await drainFairly(
            tenants,
            { maxItems: NONE, deadline: 1_500, clock: () => now, random: seeded(9) },
            async () => {
                listed += 1
                now += 10
                return ['row']
            },
            (row) => row,
            async () => {
                ran += 1
                now += 1
            },
        )
        expect({ listed, ran }).toEqual({ listed: 100, ran: 100 })
        expect(left).toEqual({ deferred: 0, stoppedBy: null })
    })

    test('maxItems counts every pass, not each', async () => {
        // 20 tenants at 10 ms a listing, one row each, rows instant, a 100 ms window: the first pass lists 5 (to 50 ms)
        // and runs them; the second may start only 2 more of the 3 it lists.
        let now = 0
        const ran: string[] = []
        const tenants = Array.from({ length: 20 }, (_, i) => ({ id: `t${String(i).padStart(2, '0')}` }))
        const left = await drainFairly(
            tenants,
            { maxItems: 7, deadline: 100, clock: () => now, random: seeded(4) },
            async (tenantId) => {
                now += 10
                return [`${tenantId}-0`]
            },
            (row) => row,
            async (row) => void ran.push(row),
        )
        expect(ran).toHaveLength(7)
        expect(left).toEqual({ deferred: 1, stoppedBy: 'items' })
    })

    test('a drain that starts at or past its deadline lists nothing', async () => {
        const left = await drainFairly(
            [{ id: 'a' }],
            { maxItems: NONE, deadline: 10, clock: () => 12 },
            async () => {
                throw new Error('listed after the deadline')
            },
            (row: string) => row,
            async () => undefined,
        )
        expect(left).toEqual({ deferred: 0, stoppedBy: 'time' })
    })

    test('a listing the deadline cut short reports the stop even when it started nothing because nothing was listed', async () => {
        const left = await drainFairly(
            [{ id: 'a' }],
            { maxItems: NONE, deadline: 0, clock: () => 0 },
            async () => {
                throw new Error('listed after the deadline')
            },
            (row: string) => row,
            async () => undefined,
        )
        expect(left).toEqual({ deferred: 0, stoppedBy: 'time' })
    })

    test('the starvation case: tenants with long backlogs do not keep a tenant out, tick after tick', async () => {
        // The case oldest-due ordering lost: two tenants with backlogs a thousand rows deep and older than a third
        // tenant's, and ticks with room for two turns. Served rows are claimed and leave the queue; the rest stay.
        const backlog: Record<string, number> = { a: 1000, b: 1000, c: 1000 }
        const served: Record<string, number> = { a: 0, b: 0, c: 0 }
        const random = seeded(97)
        for (let tick = 0; tick < 60; tick++) {
            await drainFairly(
                Object.keys(backlog).map((id) => ({ id })),
                { maxItems: 2, deadline: NONE, random },
                async (tenantId) =>
                    Array.from({ length: Math.min(3, backlog[tenantId]!) }, (_, i) => `${tenantId}-${i}`),
                (row) => row,
                async (_row, tenantId) => {
                    served[tenantId]! += 1
                    backlog[tenantId]! -= 1
                },
            )
        }
        // Each tenant has a two-in-three chance of a turn each tick: about 40 of 60. Far from starving.
        for (const tenant of ['a', 'b', 'c']) expect(served[tenant]).toBeGreaterThanOrEqual(25)
    })

    test('tenants with nothing due do not tilt the odds between those with something due', async () => {
        // Ten tenants, two with due work, one turn a tick: each of the two should get about half the turns, whatever
        // the idle tenants' ids.
        const tenants = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((id) => ({ id }))
        const served: Record<string, number> = {}
        const random = seeded(121)
        for (let tick = 0; tick < 2000; tick++) {
            await drainFairly(
                tenants,
                { maxItems: 1, deadline: NONE, random },
                async (tenantId) => (tenantId === 'a' || tenantId === 'b' ? [tenantId] : []),
                (row) => row,
                async (_row, tenantId) => {
                    served[tenantId] = (served[tenantId] ?? 0) + 1
                },
            )
        }
        expect(served['a']).toBeGreaterThan(850) // 1000 expected
        expect(served['b']).toBeGreaterThan(850)
    })

    test("rows that fail and never advance cannot keep a healthy tenant's row out of every tick", async () => {
        // A hundred tenants each hold a row that fails every time and stays due (a schedule whose spec no longer
        // parses); one more tenant, last in id order, holds a healthy row. Each tick has room for a hundred turns.
        const tenants = [
            ...Array.from({ length: 100 }, (_, i) => ({ id: `stuck-${String(i).padStart(3, '0')}` })),
            { id: 'zz-healthy' },
        ]
        let healthy = 0
        const random = seeded(135)
        for (let tick = 0; tick < 50; tick++) {
            await drainFairly(
                tenants,
                { maxItems: 100, deadline: NONE, random },
                async (tenantId) => [tenantId],
                (row) => row,
                async (_row, tenantId) => {
                    if (tenantId === 'zz-healthy') healthy += 1
                },
            )
        }
        // A hundred chances in a hundred and one, each tick.
        expect(healthy).toBeGreaterThanOrEqual(45)
    })

    test("a tenant's own failing row, listed first as its oldest, does not take that tenant's only turn every tick", async () => {
        // One tenant among many busy ones gets one turn a tick; its oldest due row fails every time and stays due.
        let healthy = 0
        const random = seeded(64)
        for (let tick = 0; tick < 200; tick++) {
            await drainFairly(
                [{ id: 't' }],
                { maxItems: 1, deadline: NONE, random },
                async () => ['t-0-stuck', 't-1-healthy'],
                (row) => row,
                async (row) => {
                    if (row === 't-1-healthy') healthy += 1
                },
            )
        }
        expect(healthy).toBeGreaterThan(70) // 100 expected
    })
})

describe('drainFairly with no bound', () => {
    test("keeps each tenant's rows oldest first, since every row runs", async () => {
        const ran: string[] = []
        await drainFairly(
            [{ id: 't' }],
            resolveDrainBudget(undefined),
            async () => ['t-0', 't-1', 't-2', 't-3'],
            (row) => row,
            async (row) => {
                ran.push(row)
            },
        )
        expect(ran).toEqual(['t-0', 't-1', 't-2', 't-3'])
    })
})

describe('resolveDrainBudget, listingLimit and beforeDeadline', () => {
    test('no budget is no bound, which lists every row', () => {
        const budget = resolveDrainBudget(undefined)
        expect(budget).toEqual({ maxItems: NONE, deadline: NONE })
        expect(listingLimit(budget)).toBeNull()
        expect(beforeDeadline(budget)).toBe(true)
    })

    test('a bound lists one row more than it may start, per tenant', () => {
        expect(listingLimit(resolveDrainBudget({ maxItems: 100, deadline: 0 }))).toBe(101)
    })

    test('refuses a budget no drain can honour', () => {
        expect(() => resolveDrainBudget({ maxItems: 0, deadline: 1 })).toThrow(/maxItems must be a whole number/)
        expect(() => resolveDrainBudget({ maxItems: 1.5, deadline: 1 })).toThrow(/maxItems/)
        expect(() => resolveDrainBudget({ maxItems: Number.NaN, deadline: 1 })).toThrow(/maxItems/)
        expect(() => resolveDrainBudget({ maxItems: 1, deadline: Number.NaN })).toThrow(/deadline must be an instant/)
        expect(() => resolveDrainBudget({ maxItems: 1, deadline: Number.NEGATIVE_INFINITY })).toThrow(/deadline/)
    })

    test('a drain may start only before its deadline', () => {
        expect(beforeDeadline({ maxItems: 1, deadline: 10, clock: () => 9 })).toBe(true)
        expect(beforeDeadline({ maxItems: 1, deadline: 10, clock: () => 10 })).toBe(false)
    })
})
