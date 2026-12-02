import type { KyselyPlugin } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { DrainBudget } from '../db/drain-budget'
import type { DbPort } from '../ports/db'
import type { JobsPort } from '../ports/jobs'

// What each part of the tick is handed, whatever the wake took (safeinsights/sssb#361). The drains are stand-ins that
// record their budget and start nothing; the database is the fake one, whose first query (the wake) moves the clock.
const seen = vi.hoisted(() => ({
    deadlines: {} as Record<string, number>,
    t: 0,
    wakeMs: 0,
    db: undefined as unknown,
}))

vi.mock('../adapters/index', async () => {
    const jobs: JobsPort = {
        async start() {},
        async sweep(_now, budget) {
            if (budget) seen.deadlines['sweep'] = budget.deadline
            return 0
        },
    }
    return {
        get db() {
            return seen.db
        },
        jobs,
        isSimulated: false,
    }
})
vi.mock('../db/schedules', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/schedules')>()),
    runDueSchedules: async (_db: unknown, _jobs: unknown, _now: unknown, budget: DrainBudget) => {
        seen.deadlines['schedules'] = budget.deadline
        return { spawned: 0, failed: 0, deferred: 0, stoppedBy: null }
    },
}))
vi.mock('../db/jobs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/jobs')>()),
    runDueRetries: async (_db: unknown, _jobs: unknown, _now: unknown, budget: DrainBudget) => {
        seen.deadlines['retries'] = budget.deadline
        return { started: 0, failed: 0, deferred: 0, stoppedBy: null }
    },
}))
vi.mock('../db/webhooks', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/webhooks')>()),
    runDueDeliveries: async (_db: unknown, _now: unknown, _dispatch: unknown, budget: DrainBudget) => {
        seen.deadlines['deliveries'] = budget.deadline
        return { delivered: 0, failed: 0, dead: 0, deferred: 0, stoppedBy: null }
    },
}))
// The personal-data work, after the deliveries: each of its three parts records the deadline it is handed.
vi.mock('./personal-data-tick', () => ({
    runPersonalDataTick: async (
        _db: unknown,
        _now: unknown,
        _deps: unknown,
        budgets: { erasures: DrainBudget; replay: DrainBudget; exports: DrainBudget },
    ) => {
        seen.deadlines['erasures'] = budgets.erasures.deadline
        seen.deadlines['replay'] = budgets.replay.deadline
        seen.deadlines['exports'] = budgets.exports.deadline
        const none = { ran: 0, failed: 0, deferred: 0, stoppedBy: null }
        return { erasures: none, erasureReplay: null, exports: none }
    },
}))

const tmp = makeTestTmpDir('app-scheduled-tick-windows-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

/** A fresh clock at 0, and a fresh database whose first query moves it to `seen.wakeMs`. */
async function freshTick(): Promise<void> {
    const { fakeDb } = await import('../adapters/fake/db')
    seen.deadlines = {}
    seen.t = 0
    let first = true
    const plugin: KyselyPlugin = {
        transformQuery: (args) => args.node,
        async transformResult(args) {
            if (first) {
                first = false
                seen.t = seen.wakeMs
            }
            return args.result
        },
    }
    seen.db = { ...fakeDb, getDb: () => fakeDb.getDb().withPlugin(plugin) } satisfies DbPort
}

/** The server's limit (`SssbApp`'s server function), and what may follow a start of each kind inside it. */
const SERVER_LIMIT_MS = 30_000
const DELIVERY_TAIL_MS = 14_000 // the POST's 10 seconds, and its claim, record and audit transactions
const START_TAIL_MS = 12_000 // a spawn's or a retry's transactions, the runner's start call, a failed retry's notification
/**
 * The personal-data work's windows (safeinsights/sssb#101, #388), counted from the request's start whatever the wake
 * took: what follows their starts is bounded from the start too (an erasure's run starts no step after 19 seconds, an
 * export's copy ends by 27), so it fits in the server's limit after any wake.
 */
const PERSONAL = { erasures: 18_000, replay: 20_000, exports: 21_000 }

async function tickAfterWake(wakeMs: number, budget?: Record<string, number>): Promise<Record<string, number>> {
    const { runScheduledTick, ScheduledTickIncompleteError } = await import('./scheduled-tick')
    seen.wakeMs = wakeMs
    await freshTick()
    await runScheduledTick({ clock: () => seen.t, ...(budget && { budget }) }).catch((error: unknown) => {
        // A wake past every window starts nothing, and says so; the deadlines it handed out are still the ones to check.
        if (!(error instanceof ScheduledTickIncompleteError)) throw error
    })
    return seen.deadlines
}

describe("the tick's windows after its wake (#361)", () => {
    test('on a database that answers at once they are the windows they always were: 2, 6, 10 and 16 seconds', async () => {
        expect(await tickAfterWake(0)).toEqual({
            sweep: 2_000,
            schedules: 6_000,
            retries: 10_000,
            deliveries: 16_000,
            ...PERSONAL,
        })
    })

    test('they count from the wake, keeping their lengths, until the last start', async () => {
        expect(await tickAfterWake(5_000)).toEqual({
            sweep: 7_000,
            schedules: 11_000,
            retries: 15_000,
            deliveries: 16_000,
            ...PERSONAL,
        })
        expect(await tickAfterWake(14_000)).toEqual({
            sweep: 16_000,
            schedules: 18_000,
            retries: 18_000,
            deliveries: 16_000,
            ...PERSONAL,
        })
    })

    test.each([
        0, 500, 999, 1_000, 5_000, 10_000, 12_000, 14_000, 15_000, 16_000, 18_000, 20_000, 21_999, 22_000, 29_000,
    ])("after a %i ms wake, nothing starts so late that what follows it outruns the server's limit", async (wakeMs) => {
        const deadlines = await tickAfterWake(wakeMs)
        expect(deadlines['deliveries']).toBe(16_000)
        expect(deadlines['deliveries']! + DELIVERY_TAIL_MS).toBeLessThanOrEqual(SERVER_LIMIT_MS)
        for (const drain of ['schedules', 'retries'] as const) {
            expect(deadlines[drain]! + START_TAIL_MS, drain).toBeLessThanOrEqual(SERVER_LIMIT_MS)
            // Never shorter than on a database that answers at once.
            expect(deadlines[drain]!, drain).toBeGreaterThanOrEqual({ schedules: 6_000, retries: 10_000 }[drain])
        }
        // The personal-data work keeps its windows from the request's start, in its order.
        expect({
            erasures: deadlines['erasures'],
            replay: deadlines['replay'],
            exports: deadlines['exports'],
        }).toEqual(PERSONAL)
        // The sweep runs only while its window is open, and is handed it.
        if (deadlines['sweep'] !== undefined) {
            expect(deadlines['sweep'] + START_TAIL_MS).toBeLessThanOrEqual(SERVER_LIMIT_MS)
            expect(deadlines['sweep']).toBeGreaterThan(wakeMs)
        }
    })

    test("a server with a longer limit moves the last start with its deliveries' window", async () => {
        const budget = { deliveriesWindowMs: 40_000 }
        expect(await tickAfterWake(0, budget)).toEqual({
            sweep: 2_000,
            schedules: 6_000,
            retries: 10_000,
            deliveries: 40_000,
            ...PERSONAL,
        })
        expect(await tickAfterWake(38_000, budget)).toEqual({
            sweep: 40_000,
            schedules: 42_000,
            retries: 42_000,
            deliveries: 40_000,
            ...PERSONAL,
        })
    })

    test('a deliveries window of Infinity unbounds the tick, as it unbounds the drain: the wake is not given up on', async () => {
        const budget = { deliveriesWindowMs: Number.POSITIVE_INFINITY }
        expect(await tickAfterWake(0, budget)).toEqual({
            sweep: 2_000,
            schedules: 6_000,
            retries: 10_000,
            deliveries: Number.POSITIVE_INFINITY,
            ...PERSONAL,
        })
    })
})
