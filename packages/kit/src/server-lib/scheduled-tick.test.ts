import type { KyselyPlugin } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { DbPort } from '../ports/db'
import { DatabaseUnavailableError } from '../ports/errors'
import type { JobsPort, SubmittedJob } from '../ports/jobs'

// The registry is the one thing `runScheduledTick` takes from '../adapters/index' (a real import trips
// server-only in a test env), so hand it the fake database and a jobs port that records what the tick spawns.
const state = vi.hoisted(() => ({
    calls: [] as SubmittedJob[],
    simulated: true,
    sweeps: [] as string[],
    startThrows: false,
    sweepBudget: undefined as unknown,
    /** Runs inside the sweep: a test moves its clock there, or makes the sweep throw. */
    onSweep: undefined as (() => void) | undefined,
    /** The database the tick is handed, when a test wants another than the fake one. */
    db: undefined as unknown,
}))
vi.mock('../adapters/index', async () => {
    const { fakeDb } = await import('../adapters/fake/db')
    const jobs: JobsPort = {
        async start(job) {
            if (state.startThrows) throw new Error('the runner refused it')
            state.sweeps.push('start')
            state.calls.push(job)
        },
        async sweep(_now, budget) {
            state.sweeps.push('sweep')
            state.sweepBudget = budget
            state.onSweep?.()
            return 0
        },
    }
    const { fakeAuth } = await import('../adapters/fake/auth')
    const { fakeEmail } = await import('../adapters/fake/email')
    return {
        get db() {
            return state.db ?? fakeDb
        },
        jobs,
        auth: fakeAuth,
        email: fakeEmail,
        get isSimulated() {
            return state.simulated
        },
    }
})

const tmp = makeTestTmpDir('app-scheduled-tick-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(async () => {
    state.calls.length = 0
    state.sweeps.length = 0
    state.simulated = true
    state.startThrows = false
    state.onSweep = undefined
    state.db = undefined
    vi.restoreAllMocks()
    vi.useRealTimers()
    const { resetClock } = await import('../adapters/fake/clock')
    resetClock()
})

const DAY_MS = 86_400_000

/** A schedule on the fixture's harbor/depot org whose next run is `nextRunAt`; returns its id. */
async function insertSchedule(nextRunAt: Date): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const org = await fakeDb
        .getDb()
        .selectFrom('organizations')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    const row = await fakeDb
        .getDb()
        .insertInto('job_schedules')
        .values({
            tenant_id: tenant.id,
            org_id: org.id,
            kind: 'digest-email',
            spec: { type: 'weekly', utcDay: 1, atUtcHour: 13, atUtcMinute: 0 },
            next_run_at: nextRunAt,
            enabled: true,
            created_by: 'test',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

/**
 * The fake database, with its first query (the tick's wake) answered by `onFirst` before it: a test moves its clock there
 * to stand for a paused cluster's resume, or throws.
 */
async function slowFirstQuery(onFirst: () => void): Promise<DbPort> {
    const { fakeDb } = await import('../adapters/fake/db')
    let first = true
    const plugin: KyselyPlugin = {
        transformQuery: (args) => args.node,
        async transformResult(args) {
            if (first) {
                first = false
                onFirst()
            }
            return args.result
        },
    }
    return { ...fakeDb, getDb: () => fakeDb.getDb().withPlugin(plugin) }
}

const firedFor = (scheduleId: string) =>
    state.calls.filter((call) => (call.payload as { scheduleId?: string }).scheduleId === scheduleId).length

describe('runScheduledTick', () => {
    test('spawns the job of a schedule that is due, once, and says how many it spawned', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))

        const first = await runScheduledTick()
        const second = await runScheduledTick() // the row advanced past now in the first tick

        expect(first.spawned).toBeGreaterThanOrEqual(1)
        expect(first.failed).toBe(0)
        expect(firedFor(id)).toBe(1)
        expect(second.spawned).toBe(0)
        expect(firedFor(id)).toBe(1)
    })

    test('leaves a schedule that is not yet due alone', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() + 2 * DAY_MS))

        await runScheduledTick()

        expect(firedFor(id)).toBe(0)
    })

    test("in a simulated world it ticks on the Simulator's world clock, so advancing the clock fires the schedule", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { advanceClockMs } = await import('../adapters/fake/clock')
        const id = await insertSchedule(new Date(Date.now() + 2 * DAY_MS))

        await runScheduledTick()
        expect(firedFor(id), 'not due in real time').toBe(0)

        advanceClockMs(3 * DAY_MS)
        await runScheduledTick()
        expect(firedFor(id), 'due once the world clock is three days on').toBe(1)
    })

    test('in a real build it ticks on REAL time, whatever a world clock says (the clock is a simulated-world thing)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { advanceClockMs } = await import('../adapters/fake/clock')
        const id = await insertSchedule(new Date(Date.now() + 2 * DAY_MS))
        state.simulated = false
        advanceClockMs(3 * DAY_MS) // a stray offset file: three days on in world time, nothing in real time

        await runScheduledTick()

        expect(firedFor(id), 'due only in world time, so a real tick must leave it').toBe(0)
    })

    test("sweeps the jobs port's lost jobs, when it has a sweep, before it spawns anything", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        await insertSchedule(new Date(Date.now() - DAY_MS))
        await runScheduledTick()
        expect(state.sweeps[0]).toBe('sweep')
        expect(state.sweeps.filter((call) => call === 'start').length).toBeGreaterThan(0)
    })

    test('spawns no more schedules than its bound, and the next tick spawns the rest (safeinsights/sssb#97)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const ids = [
            await insertSchedule(new Date(Date.now() - 2 * 60_000)),
            await insertSchedule(new Date(Date.now() - 60_000)),
        ]

        const first = await runScheduledTick({ budget: { maxSchedules: 1 } })
        expect(first).toMatchObject({ spawned: 1, failed: 0, stoppedBy: 'items' })
        expect(first.deferred).toBeGreaterThanOrEqual(1)
        expect(ids.map(firedFor).sort()).toEqual([0, 1])

        const second = await runScheduledTick({ budget: { maxSchedules: 1 } })
        expect(second).toMatchObject({ spawned: 1, deferred: 0, stoppedBy: null })
        expect(ids.map(firedFor)).toEqual([1, 1])
    })

    test("on a database that is up, measures each drain's window from the tick's start, and a spent schedules window leaves the deliveries theirs", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        // The wake answers at once (0), and the sweep takes until 5 seconds: past a 4-second schedules window, inside the
        // default deliveries one.
        let t = 0
        state.onSweep = () => {
            t = 5_000
        }

        const result = await runScheduledTick({ budget: { schedulesWindowMs: 4_000 }, clock: () => t })
        expect(result).toMatchObject({ spawned: 0, deferred: 0, stoppedBy: 'time', wakeMs: 0 })
        expect(result.deliveries.stoppedBy).not.toBe('time')
        expect(firedFor(id)).toBe(0)

        await runScheduledTick()
        expect(firedFor(id), 'still due, so the next tick spawns it').toBe(1)
    })

    test("measures the deliveries window from the tick's start, not from the wake's end nor where the deliveries drain begins", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // The wake takes 0.9 seconds and the sweep ends at 4.5: past a 4-second deliveries window counted from the tick's
        // start, inside one counted from the wake's end (4.9).
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 900
        })
        state.onSweep = () => {
            t = 4_500
        }

        const result = await runScheduledTick({ budget: { deliveriesWindowMs: 4_000 }, clock: () => t })
        expect(result.deliveries).toMatchObject({ delivered: 0, failed: 0, dead: 0, stoppedBy: 'time' })
        expect(result.wakeMs).toBe(900)
    })

    test('wakes the database first and counts the windows from its answer: one that resumes in 14 s still spawns a due schedule (#361)', async () => {
        const { runScheduledTick, scheduledTickResponse } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 14_000
        })

        const result = await runScheduledTick({ clock: () => t })

        expect(result).toMatchObject({ spawned: 1, failed: 0, stoppedBy: null, wakeMs: 14_000 })
        expect(firedFor(id)).toBe(1)
        // The sweep's window, too, counts from the wake: 14 + 2 seconds.
        expect(state.sweepBudget).toMatchObject({ deadline: 16_000 })

        // And the route answers it as a tick that did its work.
        await insertSchedule(new Date(Date.now() - 60_000))
        t = 0
        state.db = await slowFirstQuery(() => {
            t = 14_000
        })
        const response = await scheduledTickResponse({ clock: () => t })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ ok: true, spawned: 1, wakeMs: 14_000 })
    })

    test('a database that cannot be reached runs nothing, and the route answers 503 with Retry-After (#361)', async () => {
        const { runScheduledTick, scheduledTickResponse } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const unreachable = () => {
            throw new DatabaseUnavailableError('resuming', 'RDS Data API: the database is not available (resuming)')
        }

        state.db = await slowFirstQuery(unreachable)
        await expect(runScheduledTick()).rejects.toMatchObject({ name: 'DatabaseUnavailableError', reason: 'resuming' })

        state.db = await slowFirstQuery(unreachable)
        const response = await scheduledTickResponse()
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toEqual({ ok: false, error: 'database-unavailable', reason: 'resuming' })
        expect(warn).toHaveBeenCalled()

        // Any other failure of the wake says the same: the database cannot be used now.
        state.db = await slowFirstQuery(() => {
            throw new Error('connect ECONNREFUSED')
        })
        await expect(runScheduledTick()).rejects.toMatchObject({
            name: 'DatabaseUnavailableError',
            reason: 'unavailable',
        })

        expect(state.sweeps, 'no sweep and no spawn').toEqual([])
        expect(firedFor(id)).toBe(0)
    })

    test("gives up on a wake that does not answer by the tick's last start, 22 seconds, inside the server's 30 (#361)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { fakeDb } = await import('../adapters/fake/db')
        state.db = { ...fakeDb, ready: () => new Promise<void>(() => undefined) }
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

        let settled: unknown
        const tick = runScheduledTick().then(
            () => (settled = 'resolved'),
            (error: unknown) => (settled = error),
        )
        await vi.advanceTimersByTimeAsync(21_999)
        expect(settled, 'still waiting at 21.999 s').toBeUndefined()
        await vi.advanceTimersByTimeAsync(1)
        await tick
        expect(settled).toMatchObject({ name: 'DatabaseUnavailableError', reason: 'timed-out' })
        expect(state.sweeps).toEqual([])
    })

    test('a wake that leaves a drain no time runs what it can, then answers 503 naming the drain (#361)', async () => {
        const { ScheduledTickIncompleteError, runScheduledTick, scheduledTickResponse } =
            await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        // 17 seconds: past the deliveries' window (16 from the tick's start), inside the others' (22 at the latest).
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 17_000
        })

        const error = await runScheduledTick({ clock: () => t }).catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(ScheduledTickIncompleteError)
        const incomplete = error as InstanceType<typeof ScheduledTickIncompleteError>
        expect(incomplete.starved).toEqual(['deliveries'])
        expect(incomplete.sweepFailed).toBe(false)
        // Schedules an earlier test left due are spawned with it, so at least one.
        expect(incomplete.result.spawned).toBeGreaterThanOrEqual(1)
        expect(incomplete.result).toMatchObject({ wakeMs: 17_000, deliveries: { stoppedBy: 'time' } })
        expect(firedFor(id), 'the schedule was spawned all the same').toBe(1)

        t = 0
        state.db = await slowFirstQuery(() => {
            t = 17_000
        })
        const response = await scheduledTickResponse({ clock: () => t })
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toMatchObject({
            ok: false,
            error: 'tick-incomplete',
            starved: ['deliveries'],
            sweepFailed: false,
            wakeMs: 17_000,
        })
    })

    test('a wake that ends past every window runs nothing and names every drain', async () => {
        const { ScheduledTickIncompleteError, runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 22_000
        })

        const error = await runScheduledTick({ clock: () => t }).catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(ScheduledTickIncompleteError)
        expect((error as InstanceType<typeof ScheduledTickIncompleteError>).starved).toEqual([
            'sweep',
            'schedules',
            'retries',
            'deliveries',
        ])
        expect(state.sweeps).toEqual([])
        expect(firedFor(id)).toBe(0)
    })

    test('a short wake that leaves a drain no time is the bound working, not a failure: the next tick takes the rows', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // 0.9 seconds of wake (under the second that says the database was asleep), then a sweep that runs to 17.
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 900
        })
        state.onSweep = () => {
            t = 17_000
        }

        const result = await runScheduledTick({ clock: () => t })
        expect(result).toMatchObject({ spawned: 0, stoppedBy: 'time', deliveries: { stoppedBy: 'time' } })
    })

    test("a sweep that throws does not stop the drains, and the tick reports it: the route's 503 (#361)", async () => {
        const { ScheduledTickIncompleteError, runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        state.onSweep = () => {
            throw new Error('the runner could not be asked')
        }

        const error = await runScheduledTick().catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(ScheduledTickIncompleteError)
        expect(error).toMatchObject({ sweepFailed: true, starved: [] })
        expect((error as InstanceType<typeof ScheduledTickIncompleteError>).result.spawned).toBeGreaterThanOrEqual(1)
        expect(firedFor(id)).toBe(1)
    })

    test('a budget field given as undefined means its default, not a broken tick', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        const unset: number | undefined = undefined
        const result = await runScheduledTick({ budget: { maxSchedules: unset, deliveriesWindowMs: unset } })
        expect(result.failed).toBe(0)
        expect(firedFor(id)).toBe(1)
    })

    test("notifies a job's end when its last retry could not be started (safeinsights/sssb#135)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { fakeDb } = await import('../adapters/fake/db')
        const { recordJobStatus, submitJob } = await import('../db/jobs')
        const tenant = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const org = await fakeDb
            .getDb()
            .selectFrom('organizations')
            .select('id')
            .where('tenant_id', '=', tenant.id)
            .where('slug', '=', 'depot')
            .executeTakeFirstOrThrow()
        // Attempts 1 and 2 failed an hour ago, so attempt 3 (the last) is due now.
        const past = new Date(Date.now() - 3_600_000)
        const { id } = await submitJob(
            fakeDb,
            { start: async () => undefined },
            { tenantId: tenant.id, orgId: org.id, kind: 'flaky-dockets', payload: {} },
        )
        const second = await recordJobStatus(fakeDb, tenant.id, id, 'failed', { error: 'one', now: past })
        const third = await recordJobStatus(fakeDb, tenant.id, second.retry!.jobId, 'failed', {
            error: 'two',
            now: past,
        })
        state.startThrows = true

        const result = await runScheduledTick()

        expect(result.retries).toMatchObject({ failed: 1 })
        const notified = await fakeDb
            .getDb()
            .selectFrom('notifications')
            .select('payload')
            .where('kind', '=', 'job.completed')
            .execute()
        expect(notified.map((n) => n.payload)).toContainEqual(
            expect.objectContaining({ jobId: third.retry!.jobId, status: 'failed', attempts: 3 }),
        )
    })

    test("gives the jobs port's sweep a budget of its own: a hundred jobs, and the tick's first two seconds (#252)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        let readings = 0
        await runScheduledTick({ clock: () => (readings++ === 0 ? 1_000 : 1_000) })
        expect(state.sweepBudget).toMatchObject({ maxItems: 100, deadline: 3_000 })
        await runScheduledTick({ budget: { maxSweep: 5, sweepWindowMs: 500 }, clock: () => 0 })
        expect(state.sweepBudget).toMatchObject({ maxItems: 5, deadline: 500 })
    })

    test("refuses a malformed sweep budget, as it does a drain's, rather than unbounding or stopping the sweep (#252)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        state.sweepBudget = undefined
        await expect(runScheduledTick({ budget: { maxSweep: Number.NaN } })).rejects.toThrow(RangeError)
        await expect(runScheduledTick({ budget: { maxSweep: 0 } })).rejects.toThrow(RangeError)
        await expect(runScheduledTick({ budget: { sweepWindowMs: Number.NaN } })).rejects.toThrow(RangeError)
        expect(state.sweepBudget, 'no sweep ran').toBeUndefined()
    })

    test('reports the outbound-delivery drain beside the schedules', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result.deliveries).toEqual({
            delivered: expect.any(Number),
            failed: expect.any(Number),
            dead: expect.any(Number),
            deferred: expect.any(Number),
            stoppedBy: null,
        })
    })
})
