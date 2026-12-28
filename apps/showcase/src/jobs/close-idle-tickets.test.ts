import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { setOrgTimeZone } from '@sssb/kit/db/org-time-zone'
import { runDueSchedules } from '@sssb/kit/db/schedules'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import type { JobHandler } from '@sssb/kit/ports/jobs'
import { closeIdleTicketsHandler } from './close-idle-tickets'

/**
 * The nightly sweep the app guide's jobs topic prints, over the real schema: once as a deployment runs it (the
 * scheduled drain, the runner's own `ctx`), then handler by hand where the instant matters.
 */

// The in-app rows are what is asserted; the deferred email and SMS are the kit's to test.
vi.mock('@sssb/kit/server-lib/defer', () => ({ deferAfterResponse: async () => undefined }))

const tmp = makeTestTmpDir('app-close-idle-')
beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

const DAY_MS = 86_400_000

async function desk() {
    const { fakeDb: db } = await import('@sssb/kit/adapters/fake/db')
    await db.ready()
    const tenantId = (await tenantIdForSlug(db, 'northwind'))!
    return {
        db,
        tenantId,
        orgId: (await orgIdForSlug(db, tenantId, 'frontline'))!,
        platformId: (await orgIdForSlug(db, tenantId, 'platform'))!,
    }
}

let refs = 0
/** Tickets of a team's, last touched at `updatedAt`; their ids. */
async function tickets(orgId: string, updatedAt: Date, count = 1, status = 'pending'): Promise<string[]> {
    const { db, tenantId } = await desk()
    const rows = await db
        .getDb()
        .insertInto('tickets')
        .values(
            Array.from({ length: count }, () => ({
                tenant_id: tenantId,
                org_id: orgId,
                ref: `IDLE-${(refs += 1)}`,
                subject: 'Waiting on the customer',
                body: '',
                status,
                updated_at: updatedAt.toISOString(),
            })),
        )
        .returning('id')
        .execute()
    return rows.map((row) => row.id)
}

async function statusOf(id: string): Promise<string> {
    const { db } = await desk()
    return (await db.getDb().selectFrom('tickets').select('status').where('id', '=', id).executeTakeFirstOrThrow())
        .status
}

/** The in-app notices of `kind` in a team: who got each, and what it says. */
async function notices(orgId: string, kind: string) {
    const { db } = await desk()
    const rows = await db
        .getDb()
        .selectFrom('notifications')
        .select(['recipient_user_id', 'payload'])
        .where('org_id', '=', orgId)
        .where('kind', '=', kind)
        .orderBy('recipient_user_id')
        .execute()
    return rows.map((row) => ({ to: row.recipient_user_id, payload: row.payload }))
}

/** Runs the handler alone at `now`, and says what it handed `ctx.notify.admins`. */
async function sweepAt(now: Date, app?: { timeZone: string | undefined }) {
    const { db, tenantId, orgId } = await desk()
    const admins = vi.fn(async () => 1)
    const ctx = {
        db: { ...db, now: () => now },
        auth: { listMembers: async () => [] },
        notify: { admins, member: async () => true },
        tenantId,
        orgId,
        jobId: 'job-1',
        ...(app && { app }),
    } as unknown as Parameters<JobHandler>[1]
    await closeIdleTicketsHandler({}, ctx)
    return admins
}

beforeEach(async () => {
    const { db } = await desk()
    await db.getDb().deleteFrom('notifications').execute()
    await db.getDb().deleteFrom('tickets').execute()
}, 60_000)

test("a night's tick closes each team's idle tickets, on the trail, and tells its admins and staff once", async () => {
    const { db, tenantId, orgId, platformId } = await desk()
    const { fakeJobs } = await import('@sssb/kit/adapters/fake/jobs')
    const ago = (days: number) => new Date(Date.now() - days * DAY_MS)
    const [idle] = await tickets(orgId, ago(32))
    const [recent] = await tickets(orgId, ago(5))
    const [open] = await tickets(orgId, ago(32), 1, 'open')
    const [elsewhere] = await tickets(platformId, ago(32))

    const { failed } = await runDueSchedules(db, fakeJobs, new Date(Date.now() + DAY_MS))
    expect(failed).toBe(0)

    expect(await statusOf(idle!)).toBe('resolved')
    expect(await statusOf(recent!)).toBe('pending')
    expect(await statusOf(open!)).toBe('open')
    expect(await statusOf(elsewhere!)).toBe('resolved')
    const trail = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select(['org_id', 'actor_user_id', 'subject_id'])
            .where('action', '=', 'ticket.updated')
            .where('subject_id', 'in', [idle!, recent!, open!, elsewhere!])
            .execute(),
    )
    expect(trail).toHaveLength(2)
    expect(trail).toContainEqual({ org_id: orgId, actor_user_id: 'system:scheduler', subject_id: idle })
    expect(trail).toContainEqual({ org_id: platformId, actor_user_id: 'system:scheduler', subject_id: elsewhere })

    // The desk's admin and its staff, never its member; and no second notice that the job itself ended.
    expect(await notices(orgId, 'tickets.closed')).toEqual([
        { to: 'person-admin', payload: { count: 1 } },
        { to: 'person-staff', payload: { count: 1 } },
    ])
    const ended = await notices(orgId, 'job.completed')
    expect(ended.filter(({ payload }) => (payload as { jobKind: string }).jobKind === 'close-idle-tickets')).toEqual([])
})

describe("the team's day", () => {
    // 02:00 UTC on the 28th is still the 27th in Chicago, so 30 days back is the 28th or the 27th of November.
    const NIGHT = new Date('2026-12-28T02:00:00Z')
    const TOUCHED = new Date('2026-11-27T12:00:00Z')
    const setZone = async (timeZone: string | null) => {
        const { db, tenantId, orgId } = await desk()
        await setOrgTimeZone(db, { tenantId, orgId, timeZone, actorUserId: 'person-admin' })
    }

    test.each([
        ["the team's zone", 'America/Chicago', undefined, 'pending'],
        ["the deployment's, for a team with none", null, 'America/Chicago', 'pending'],
        ["the team's before the deployment's", 'UTC', 'America/Chicago', 'resolved'],
        ['UTC, with neither', null, undefined, 'resolved'],
    ])('is read in %s', async (_name, team, deployment, status) => {
        const { orgId } = await desk()
        await setZone(team)
        const [id] = await tickets(orgId, TOUCHED)
        const admins = await sweepAt(NIGHT, { timeZone: deployment })
        expect(await statusOf(id!)).toBe(status)
        expect(admins).toHaveBeenCalledTimes(status === 'resolved' ? 1 : 0)
    })
})

test('more than a batch is closed in one run, and counted in one notice', async () => {
    const { orgId } = await desk()
    const ids = await tickets(orgId, new Date(Date.now() - 40 * DAY_MS), 101)
    const admins = await sweepAt(new Date())
    expect(await statusOf(ids[0]!)).toBe('resolved')
    expect(await statusOf(ids[100]!)).toBe('resolved')
    expect(admins).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ orgId, kind: 'tickets.closed', payload: { count: 101 } }),
    )
})
