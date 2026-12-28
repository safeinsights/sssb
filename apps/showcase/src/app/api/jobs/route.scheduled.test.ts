import { createRequire } from 'node:module'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { runDueSchedules } from '@sssb/kit/db/schedules'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'

/** The list over the simulated database and jobs runner: only who is asking is stood in for. */
vi.mock('@sssb/kit/adapters/index', async (original) => {
    const real = await original<typeof import('@sssb/kit/adapters/index')>()
    const admin = {
        id: 'person-admin',
        name: 'Ada',
        email: 'ada@example.test',
        emailVerified: true,
        role: 'admin',
        locale: 'en',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        restricted: false,
    }
    return { ...real, auth: { ...real.auth, requireUser: async () => admin } }
})
// The registry is a server-only module; the marker package is the kit's dependency.
const fromKit = createRequire(new URL('../../../../../../packages/kit/package.json', import.meta.url))
vi.doMock(fromKit.resolve('server-only'), () => ({}))
vi.mock('@sssb/kit/server-lib/defer', () => ({ deferAfterResponse: async () => undefined }))

const tmp = makeTestTmpDir('app-jobs-list-')
beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

const DAY_MS = 86_400_000

test('an export stays on the list after ten nights of scheduled runs', async () => {
    const { db, jobs } = await import('@sssb/kit/adapters/index')
    const { GET, POST } = await import('./route')
    const submitted = await POST(
        new Request('http://localhost/api/jobs', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ kind: 'export-tickets' }),
        }),
    )
    expect(submitted.status).toBe(201)
    const { id } = (await submitted.json()) as { id: string }

    for (let night = 1; night <= 10; night += 1) await runDueSchedules(db, jobs, new Date(Date.now() + night * DAY_MS))
    const tenantId = (await tenantIdForSlug(db, 'northwind'))!
    const orgId = (await orgIdForSlug(db, tenantId, 'frontline'))!
    // The seed schedules this desk a nightly export too, beside the sweep every team runs.
    const scheduled = await db.withTenant(tenantId, (trx) =>
        trx.selectFrom('jobs').select('kind').where('org_id', '=', orgId).where('requested_by', 'is', null).execute(),
    )
    for (const kind of ['close-idle-tickets', 'export-tickets'])
        expect(scheduled.filter((job) => job.kind === kind).length).toBeGreaterThanOrEqual(10)

    const listed = (await (await GET(new Request('http://localhost/api/jobs'))).json()) as {
        jobs: { id: string; downloadUrl: string | null }[]
    }
    expect(listed.jobs.map((job) => job.id)).toEqual([id])
    expect(listed.jobs[0]!.downloadUrl).toBeTruthy()
}, 60_000)
