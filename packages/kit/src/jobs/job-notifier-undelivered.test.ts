import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Membership } from '../ports/auth'
import type { JobHandler } from '../ports/jobs'
import { makeTestTmpDir } from '../testing/tmp-dir'

/**
 * An app's unit test that drives a job through the simulated runner (safeinsights/sssb#1372): nothing is mocked here but
 * the handler, so the fan-out meets what an app's test meets, a registry `server-only` keeps out. The job runs and tells
 * nobody, and the runner has to say so.
 */
const told = vi.hoisted(() => ({ answers: [] as unknown[] }))
const LEAD = {
    id: 'fixture-lead',
    email: 'lead@example.test',
    name: 'Lead',
    role: 'admin',
    status: 'active',
} as Membership

const notifyingHandler: JobHandler = async (_payload, ctx) => {
    const notice = {
        members: [LEAD],
        tenantId: ctx.tenantId,
        orgId: ctx.orgId ?? '',
        kind: 'docket.flagged' as const,
        payload: { docketId: ctx.jobId, label: 'from a job', orgName: 'Depot' },
    }
    told.answers.push(
        await ctx.notify?.member({ ...notice, recipientUserId: LEAD.id }),
        await ctx.notify?.admins(notice),
    )
    return {}
}
vi.mock('@sssb/app-config/jobs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown> & { jobHandlers: Record<string, JobHandler> }>()
    return {
        teamSchedules: undefined,
        ...actual,
        jobHandlers: { ...actual.jobHandlers, 'quiet-dockets': notifyingHandler },
    }
})

const tmp = makeTestTmpDir('app-job-notifier-undelivered-')
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    await (await import('../adapters/fake/db')).fakeDb.ready()
}, 60_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

test('the simulated runner warns of a notice it could not deliver, with the cause, and the job still completes', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fakeDb } = await import('../adapters/fake/db')
    const { fakeJobs } = await import('../adapters/fake/jobs')
    const { submitJob } = await import('../db/jobs')
    const org = await fakeDb
        .getDb()
        .selectFrom('organizations')
        .select(['id', 'tenant_id'])
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    const { id } = await submitJob(fakeDb, fakeJobs, {
        tenantId: org.tenant_id,
        orgId: org.id,
        kind: 'quiet-dockets',
        payload: {},
    })

    expect(told.answers).toEqual([false, 0])
    const lines = warned.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('docket.flagged'))
    expect(lines).toHaveLength(2)
    for (const line of lines) {
        expect(line).toContain('cannot be imported from a Client Component module')
        expect(line).toContain('runFanOut')
    }
    const job = await fakeDb.getDb().selectFrom('jobs').select('status').where('id', '=', id).executeTakeFirstOrThrow()
    expect(job.status).toBe('completed')
})
