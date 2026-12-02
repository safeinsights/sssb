import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { JobsPort, SubmittedJob } from '../ports/jobs'

// The registry is the one thing `runScheduledTick` takes from '../adapters/index' (a real import trips
// server-only in a test env), so hand it the fake database and a jobs port that records what the tick spawns.
const state = vi.hoisted(() => ({
    calls: [] as SubmittedJob[],
    simulated: true,
    sweeps: [] as string[],
    startThrows: false,
    sweepBudget: undefined as unknown,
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
            return 0
        },
    }
    const { fakeAuth } = await import('../adapters/fake/auth')
    const { fakeEmail } = await import('../adapters/fake/email')
    const { fakeStorage } = await import('../adapters/fake/storage')
    return {
        db: fakeDb,
        jobs,
        auth: fakeAuth,
        email: fakeEmail,
        storage: fakeStorage,
        storageInUse: fakeStorage,
        personalDataExportMaxBytes: undefined,
        erasureLog: { storage: fakeStorage, key: async () => 'k'.repeat(48) },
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
 * A held erasure of harbor whose hold ended at `holdUntil`, for a person the identity provider does not know (so the
 * fixture's seeded people stay as they are for the other tests), its hold announced (the `-held` event) unless
 * `announced` is false; returns its id.
 */
async function insertErasure(holdUntil: Date, announced = true, subject = 'fixture-departed'): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    const { newErasureToken } = await import('../db/personal-data')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const row = await fakeDb
        .getDb()
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenant.id,
            kind: 'erase',
            state: 'held',
            subject_user_id: subject,
            subject_emails: [`${subject.replace('fixture-', '')}@example.test`],
            pseudonym: newErasureToken(),
            unlinked: newErasureToken(),
            requested_by: 'fixture-steward',
            // Opened a day before its hold ends: past the grace in which a missing `-held` may still be on its way.
            created_at: new Date(holdUntil.getTime() - 86_400_000).toISOString(),
            hold_until: holdUntil,
            next_run_at: holdUntil,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    if (announced) {
        const { recordAuditEvent } = await import('../db/audit')
        const org = await fakeDb
            .getDb()
            .selectFrom('organizations')
            .select('id')
            .where('tenant_id', '=', tenant.id)
            .executeTakeFirstOrThrow()
        await recordAuditEvent(fakeDb, {
            tenantId: tenant.id,
            orgId: org.id,
            actorUserId: 'fixture-steward',
            action: 'personal-data.erasure-held',
            subjectType: 'PersonalDataRequest',
            subjectId: row.id,
        })
    }
    return row.id
}

/** An export of harbor asked for a minute ago, of a person the identity provider does not know; returns its id. */
async function insertExport(subject: string): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const row = await fakeDb
        .getDb()
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenant.id,
            kind: 'export',
            state: 'requested',
            subject_user_id: subject,
            subject_emails: [],
            requested_by: subject,
            next_run_at: new Date(Date.now() - 60_000),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

async function erasureState(id: string): Promise<string | undefined> {
    const { fakeDb } = await import('../adapters/fake/db')
    const row = await fakeDb
        .getDb()
        .selectFrom('personal_data_requests')
        .select('state')
        .where('id', '=', id)
        .executeTakeFirst()
    return row?.state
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

    test("measures each drain's window from the tick's start, and a spent schedules window leaves the deliveries theirs", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        // The tick starts at 0 and every later reading is 5 seconds: past a 4-second schedules window, inside the
        // default deliveries one.
        let readings = 0
        const clock = () => (readings++ === 0 ? 0 : 5_000)

        const result = await runScheduledTick({ budget: { schedulesWindowMs: 4_000 }, clock })
        expect(result).toMatchObject({ spawned: 0, deferred: 0, stoppedBy: 'time' })
        expect(result.deliveries.stoppedBy).not.toBe('time')
        expect(firedFor(id)).toBe(0)

        await runScheduledTick()
        expect(firedFor(id), 'still due, so the next tick spawns it').toBe(1)
    })

    test("measures the deliveries window from the tick's start, not from where the deliveries drain begins", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // The tick starts at 0 and every later reading is 5 seconds: past a 4-second deliveries window counted from the
        // tick's start, though the deliveries drain itself begins at 5.
        let readings = 0
        const clock = () => (readings++ === 0 ? 0 : 5_000)

        const result = await runScheduledTick({ budget: { deliveriesWindowMs: 4_000 }, clock })
        expect(result.deliveries).toMatchObject({ delivered: 0, failed: 0, dead: 0, stoppedBy: 'time' })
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

    test('runs a due personal-data erasure in a window of its own (safeinsights/sssb#101)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertErasure(new Date(Date.now() - 60_000))

        // The tick starts at 0 and every later reading is 5 seconds: past a 4-second personal-data window.
        let readings = 0
        const clock = () => (readings++ === 0 ? 0 : 5_000)
        const late = await runScheduledTick({ budget: { personalDataWindowMs: 4_000 }, clock })
        expect(late.personalData).toEqual({ ran: 0, failed: 0, deferred: 0, stoppedBy: 'time' })
        expect(await erasureState(id)).toBe('held')

        const result = await runScheduledTick()
        expect(result.personalData).toEqual({ ran: 1, failed: 0, deferred: 0, stoppedBy: null })
        expect(await erasureState(id), 'the first pass ran; the settle pass is 15 minutes away').toBe('settling')
    })

    test('replays the erasure log after the erasures, in a window of its own (safeinsights/sssb#101)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // Past a 4-second replay window, the replay starts nothing; within its default window it lists every tenant's
        // log (none here) and replays nothing.
        let readings = 0
        const clock = () => (readings++ === 0 ? 0 : 5_000)
        const late = await runScheduledTick({ budget: { erasureReplayWindowMs: 4_000 }, clock })
        expect(late.erasureReplay).toEqual({
            reopened: 0,
            resumed: 0,
            reconciled: 0,
            skipped: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: 'time',
        })
        expect((await runScheduledTick()).erasureReplay).toEqual({
            reopened: 0,
            resumed: 0,
            reconciled: 0,
            skipped: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
        })
    })

    test('runs due exports last, after the replay, in a window of their own (safeinsights/sssb#388)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertExport('fixture-export-only')

        // Past a 4-second export window, the export half starts nothing; the erasure half keeps its own window.
        let readings = 0
        const clock = () => (readings++ === 0 ? 0 : 5_000)
        const late = await runScheduledTick({ budget: { personalDataExportsWindowMs: 4_000 }, clock })
        expect(late.personalDataExports).toEqual({ ran: 0, failed: 0, deferred: 0, stoppedBy: 'time' })
        expect(late.personalData, 'the erasure half does not run an export').toEqual({
            ran: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
        })
        expect(await erasureState(id)).toBe('requested')

        const result = await runScheduledTick()
        expect(result.personalDataExports).toEqual({ ran: 1, failed: 0, deferred: 0, stoppedBy: null })
        expect(await erasureState(id), 'the provider does not know the person').toBe('cancelled')
    })

    test("starts no export build with under a second left before the tick's export deadline (27 s on the wall clock), and leaves it due (safeinsights/sssb#388)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertExport('fixture-export-late')
        // The tick reads the wall clock once as it starts; every later reading is 26.5 seconds on. The windows are read
        // against their own clock, which stays at the tick's start, so every drain may start work.
        const start = Date.now()
        let readings = 0
        const wall = vi.spyOn(Date, 'now').mockImplementation(() => (readings++ === 0 ? start : start + 26_500))
        try {
            const late = await runScheduledTick({ clock: () => 0 })
            expect(late.personalDataExports).toMatchObject({ failed: 0 })
        } finally {
            wall.mockRestore()
        }
        expect(await erasureState(id), 'no time to build: not claimed').toBe('requested')

        await runScheduledTick()
        expect(await erasureState(id), 'the provider does not know the person').toBe('cancelled')
    })

    test('announces a held erasure whose hold was never announced, and holds it again, rather than erasing (safeinsights/sssb#101)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { fakeDb } = await import('../adapters/fake/db')
        const id = await insertErasure(new Date(Date.now() - 60_000), false, 'fixture-unannounced')

        const result = await runScheduledTick()
        expect(result.personalData).toMatchObject({ ran: 1, failed: 0 })
        expect(await erasureState(id), 'held again, nothing erased').toBe('held')
        const events = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select('action')
            .where('subject_id', '=', id)
            .execute()
        // Its start never recorded either event: the run records both, `-requested` as whoever started it.
        expect(events.map((event) => event.action).sort()).toEqual([
            'personal-data.erasure-held',
            'personal-data.erasure-requested',
        ])
        const row = await fakeDb
            .getDb()
            .selectFrom('personal_data_requests')
            .select('hold_until')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        expect(new Date(row.hold_until!).getTime()).toBeGreaterThan(Date.now())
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
