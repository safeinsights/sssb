import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import type { SweepOutcome } from '../../ports/jobs'

/** What a sweep failed: SSSB's runners answer a `SweepOutcome` (safeinsights/sssb#394), an older port a count. */
const failedOf = (outcome: number | SweepOutcome) => (typeof outcome === 'number' ? outcome : outcome.failed)

/**
 * The in-process runner (`JOBS_RUNNER=in-process`) run against the simulated world's ports: the runner is given its
 * ports and its notifier, so the fakes stand in for the deployment's real ones here, and what is tested is what it does
 * with them (claim, handler, terminal status, notification, the sweep of lost jobs).
 */
const tmp = makeTestTmpDir('app-jobs-in-process-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

type Notified = { tenantId: string; jobId: string; status: 'completed' | 'failed' }

async function harness() {
    const { fakeDb } = await import('../fake/db')
    const { fakeStorage } = await import('../fake/storage')
    const { fakeEmail } = await import('../fake/email')
    const { fakeLlm } = await import('../fake/llm')
    const { fakeAuth } = await import('../fake/auth')
    const { createInProcessJobs } = await import('./jobs-in-process')
    const { submitJob, listJobs } = await import('../../db/jobs')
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
    const ports = { db: fakeDb, storage: fakeStorage, email: fakeEmail, llm: fakeLlm, auth: fakeAuth }
    const notified: Notified[] = []
    const notify = async (input: Notified) => {
        notified.push(input)
    }
    const view = async (id: string) => {
        const found = (await listJobs(fakeDb, tenant.id, org.id)).find((v) => v.id === id)
        if (!found) throw new Error(`job ${id} not listed`)
        return found
    }
    const submit = async (jobs: ReturnType<typeof createInProcessJobs>) => {
        const { id } = await submitJob(fakeDb, jobs, {
            tenantId: tenant.id,
            orgId: org.id,
            kind: 'export-dockets',
            payload: {},
        })
        return view(id)
    }
    return { ports, notify, notified, createInProcessJobs, submit, view, tenantId: tenant.id, orgId: org.id }
}

describe('the in-process jobs runner', () => {
    test("start runs the job's handler before it returns, records its timeline and notifies", async () => {
        const { ports, notify, notified, createInProcessJobs, submit, tenantId, orgId } = await harness()
        const { IN_PROCESS_CLAIM } = await import('./jobs-in-process')
        const view = await submit(createInProcessJobs(ports, notify))
        expect(view.timeline.find((t) => t.status === 'running')?.message).toBe(IN_PROCESS_CLAIM)
        expect(view.status).toBe('completed')
        expect(view.resultKey).toBe(`exports/${tenantId}/${orgId}/${view.id}.csv`)
        expect(view.timeline.map((t) => t.status)).toEqual(['queued', 'running', 'completed'])
        expect(await ports.storage.get(view.resultKey!)).not.toBeNull()
        expect(notified).toEqual([{ tenantId, jobId: view.id, status: 'completed' }])
    })

    test("a handler's error fails the job, not the caller", async () => {
        const { ports, notify, notified, createInProcessJobs, submit, tenantId } = await harness()
        const storage = {
            ...ports.storage,
            put: async () => {
                throw new Error('bucket unreachable')
            },
        }
        const view = await submit(createInProcessJobs({ ...ports, storage }, notify))
        expect(view.status).toBe('failed')
        expect(view.error).toBe('bucket unreachable')
        expect(notified).toEqual([{ tenantId, jobId: view.id, status: 'failed' }])
    })

    test('a handler that stores, on a deployment without storage, fails the job naming the switch', async () => {
        const { ports, notify, createInProcessJobs, submit } = await harness()
        const { absentStorage } = await import('./absent')
        const view = await submit(createInProcessJobs({ ...ports, storage: absentStorage }, notify))
        expect(view.status).toBe('failed')
        expect(view.error).toMatch(/the storage port is absent: this deployment sets STORAGE_PROVIDER=none/)
    })

    test('a failed notification is logged and never fails a finished job', async () => {
        const { ports, createInProcessJobs, submit } = await harness()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            const view = await submit(
                createInProcessJobs(ports, async () => {
                    throw new Error('mail is down')
                }),
            )
            expect(view.status).toBe('completed')
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/is completed, but notifying its org failed: mail/))
        } finally {
            warn.mockRestore()
        }
    })

    test('a job another runner already claimed is left alone', async () => {
        const { ports, notify, notified, createInProcessJobs, submit, view, tenantId, orgId } = await harness()
        const jobs = createInProcessJobs(ports, notify)
        const done = await submit(jobs)
        await jobs.start({ id: done.id, kind: 'export-dockets', tenantId, orgId, payload: {} })
        expect((await view(done.id)).timeline.map((t) => t.status)).toEqual(['queued', 'running', 'completed'])
        expect(notified).toHaveLength(1)
    })

    test('the sweep fails a job it claimed and left running past the lost-after window, and only that one', async () => {
        const { ports, notify, notified, createInProcessJobs, view, tenantId, orgId } = await harness()
        const { IN_PROCESS_CLAIM, IN_PROCESS_LOST_AFTER_MS } = await import('./jobs-in-process')
        const { submitJob, recordJobStatus } = await import('../../db/jobs')
        // Jobs left `running`, as an invocation cut off mid-handler leaves one (a held runner starts nothing): one
        // this runner claimed long ago, one it claimed just now, and one another runner (CodeBuild) claimed long ago.
        const held = { start: async () => {} }
        const submit = () => submitJob(ports.db, held, { tenantId, orgId, kind: 'export-dockets', payload: {} })
        const lost = await submit()
        const fresh = await submit()
        const foreign = await submit()
        for (const { id } of [lost, fresh]) {
            await recordJobStatus(ports.db, tenantId, id, 'running', { message: IN_PROCESS_CLAIM })
        }
        await recordJobStatus(ports.db, tenantId, foreign.id, 'running', { message: 'completion webhook' })
        const stale = new Date(Date.now() - IN_PROCESS_LOST_AFTER_MS - 60_000)
        await ports.db.withTenant(tenantId, (trx) =>
            trx
                .updateTable('jobs')
                .set({ updated_at: stale.toISOString() })
                .where('id', 'in', [lost.id, foreign.id])
                .execute(),
        )

        const jobs = createInProcessJobs(ports, notify)
        expect(failedOf((await jobs.sweep?.(new Date())) ?? 0)).toBe(1)
        expect((await view(lost.id)).status).toBe('failed')
        expect((await view(lost.id)).error).toMatch(/^lost: /)
        expect((await view(fresh.id)).status).toBe('running')
        expect((await view(foreign.id)).status, "another runner's job is left to it").toBe('running')
        expect(notified).toEqual([{ tenantId, jobId: lost.id, status: 'failed' }])
        expect(failedOf((await jobs.sweep?.(new Date())) ?? 0)).toBe(0)
    })
    test('the sweep fails a job left queued past the lost-after window, whose start never ran, and notifies', async () => {
        const { ports, notify, notified, createInProcessJobs, view, tenantId, orgId } = await harness()
        const { IN_PROCESS_LOST_AFTER_MS } = await import('./jobs-in-process')
        const { submitJob } = await import('../../db/jobs')
        // The invocation ends between the row's commit and start(): modelled by a start that throws.
        const dying = {
            start: async () => {
                throw new Error('invocation ended')
            },
        }
        const orphan = submitJob(ports.db, dying, { tenantId, orgId, kind: 'export-dockets', payload: {} })
        await expect(orphan).rejects.toThrow('invocation ended')
        const queued = (await listOrgJobs(ports, tenantId, orgId)).filter((j) => j.status === 'queued')
        expect(queued).toHaveLength(1)
        const id = queued[0]!.id

        const jobs = createInProcessJobs(ports, notify)
        await jobs.sweep?.(new Date())
        expect((await view(id)).status, 'a young queued job is left alone').toBe('queued')

        await jobs.sweep?.(new Date(Date.now() + IN_PROCESS_LOST_AFTER_MS + 60_000))
        expect((await view(id)).status).toBe('failed')
        expect((await view(id)).error).toMatch(/^lost: never started/)
        expect(notified).toContainEqual({ tenantId, jobId: id, status: 'failed' })
    })

    test('a bounded sweep fails at most its count and nothing after its deadline; the next sweep takes the rest (#252)', async () => {
        const { ports, notify, createInProcessJobs, view, tenantId, orgId } = await harness()
        const { IN_PROCESS_LOST_AFTER_MS } = await import('./jobs-in-process')
        const { submitJob } = await import('../../db/jobs')
        const dying = { start: async () => Promise.reject(new Error('invocation ended')) }
        const ids: string[] = []
        for (let i = 0; i < 3; i++) {
            await submitJob(ports.db, dying, { tenantId, orgId, kind: 'export-dockets', payload: {} }).catch(
                () => undefined,
            )
        }
        for (const j of await listOrgJobs(ports, tenantId, orgId)) if (j.status === 'queued') ids.push(j.id)
        expect(ids.length).toBeGreaterThanOrEqual(3)
        const jobs = createInProcessJobs(ports, notify)
        const later = new Date(Date.now() + IN_PROCESS_LOST_AFTER_MS + 60_000)
        // Each answer says which bound left work (safeinsights/sssb#394).
        expect(await jobs.sweep!(later, { maxItems: 2, deadline: 0, clock: () => 1 }), 'past its deadline').toEqual({
            failed: 0,
            tenantsRead: 0,
            stoppedBy: 'time',
        })
        expect(await jobs.sweep!(later, { maxItems: 2, deadline: Number.MAX_SAFE_INTEGER })).toMatchObject({
            failed: 2,
            stoppedBy: 'items',
        })
        expect(await jobs.sweep!(later)).toMatchObject({ failed: ids.length - 2, stoppedBy: null })
        for (const id of ids) expect((await view(id)).status).toBe('failed')
    })

    test('a sweep that cannot list the tenants, or meets the database unavailable, throws for the tick to report (#394)', async () => {
        const { ports, notify, createInProcessJobs } = await harness()
        const { DatabaseUnavailableError } = await import('../../ports/errors')
        const unlisted = Object.create(ports.db, {
            getDb: {
                value: () => {
                    throw new Error('fixture: the listing failed')
                },
            },
        }) as typeof ports.db
        await expect(createInProcessJobs({ ...ports, db: unlisted }, notify).sweep!(new Date())).rejects.toThrow(
            /could not list tenants: fixture: the listing failed/,
        )
        const throttled = Object.create(ports.db, {
            withTenant: {
                value: async () => {
                    throw new DatabaseUnavailableError('throttled', 'fixture: throttled')
                },
            },
        }) as typeof ports.db
        await expect(
            createInProcessJobs({ ...ports, db: throttled }, notify).sweep!(new Date()),
        ).rejects.toBeInstanceOf(DatabaseUnavailableError)
    })

    test('a bounded sweep visits the tenants in a fresh random order (#252)', async () => {
        const { ports, createInProcessJobs, tenantId, orgId } = await harness()
        const { IN_PROCESS_LOST_AFTER_MS } = await import('./jobs-in-process')
        const { submitJob } = await import('../../db/jobs')
        const owner = ports.db.getDb()
        await owner
            .updateTable('jobs')
            .set({ status: 'completed' })
            .where('status', 'in', ['queued', 'running'])
            .execute()
        const lakeside = await owner
            .selectFrom('tenants')
            .innerJoin('organizations', 'organizations.tenant_id', 'tenants.id')
            .select(['tenants.id as tenantId', 'organizations.id as orgId'])
            .where('tenants.slug', '=', 'lakeside')
            .executeTakeFirstOrThrow()
        const dying = { start: async () => Promise.reject(new Error('invocation ended')) }
        for (let i = 0; i < 2; i++) {
            for (const where of [{ tenantId, orgId }, lakeside]) {
                await submitJob(ports.db, dying, { ...where, kind: 'export-dockets', payload: {} }).catch(
                    () => undefined,
                )
            }
        }
        const failedIn: string[] = []
        const jobs = createInProcessJobs(ports, async (input: Notified) => void failedIn.push(input.tenantId))
        const later = new Date(Date.now() + IN_PROCESS_LOST_AFTER_MS + 60_000)
        // Of two tenants, a random of 0 visits the later id first and one near 1 the earlier; each still has a loss.
        expect(
            failedOf(await jobs.sweep!(later, { maxItems: 1, deadline: Number.MAX_SAFE_INTEGER, random: () => 0 })),
        ).toBe(1)
        expect(
            failedOf(await jobs.sweep!(later, { maxItems: 1, deadline: Number.MAX_SAFE_INTEGER, random: () => 0.99 })),
        ).toBe(1)
        expect(failedIn).toHaveLength(2)
        expect(failedIn[0]).not.toBe(failedIn[1])
    })

    test("a schedule's job whose start() failed is failed by the sweep, never left queued", async () => {
        const { ports, notify, notified, createInProcessJobs, view, tenantId, orgId } = await harness()
        const { IN_PROCESS_LOST_AFTER_MS } = await import('./jobs-in-process')
        const { runDueSchedules } = await import('../../db/schedules')
        const schedule = await ports.db
            .getDb()
            .insertInto('job_schedules')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                kind: 'digest-email',
                spec: { type: 'weekly', utcDay: 1, atUtcHour: 13, atUtcMinute: 0 },
                next_run_at: new Date('2026-01-05T13:00:00Z'),
                enabled: true,
                created_by: 'test',
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        const before = new Set((await listOrgJobs(ports, tenantId, orgId)).map((j) => j.id))
        const throttled = {
            start: async (job: { payload: unknown }) => {
                if ((job.payload as { scheduleId?: string }).scheduleId === schedule.id) {
                    throw new Error('StartBuild throttled')
                }
            },
        }
        const fired = await runDueSchedules(ports.db, throttled, new Date('2026-01-05T13:00:30Z'))
        expect(fired.failed).toBe(1)
        const spawned = (await listOrgJobs(ports, tenantId, orgId)).filter((j) => !before.has(j.id))
        expect(spawned.map((j) => j.status)).toEqual(['queued'])
        const id = spawned[0]!.id

        await createInProcessJobs(ports, notify).sweep?.(new Date(Date.now() + IN_PROCESS_LOST_AFTER_MS + 60_000))
        expect((await view(id)).status).toBe('failed')
        expect((await view(id)).error).toMatch(/^lost: never started/)
        expect(notified).toContainEqual({ tenantId, jobId: id, status: 'failed' })
    })
})

async function listOrgJobs(ports: { db: import('../../ports/db').DbPort }, tenantId: string, orgId: string) {
    const { listJobs } = await import('../../db/jobs')
    return listJobs(ports.db, tenantId, orgId)
}
