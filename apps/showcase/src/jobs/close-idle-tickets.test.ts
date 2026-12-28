// @vitest-environment node
import { createRequire } from 'node:module'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { setOrgTimeZone } from '@sssb/kit/db/org-time-zone'
import { runDueSchedules } from '@sssb/kit/db/schedules'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import type { DbPort } from '@sssb/kit/ports/db'
import type { JobHandler } from '@sssb/kit/ports/jobs'
import { closeIdleTicketsHandler } from './close-idle-tickets'

/**
 * The nightly sweep the app guide's jobs topic prints, over the real schema: once as a deployment runs it (the
 * scheduled drain, the runner's own `ctx`), then handler by hand where the instant matters.
 */

// The Simulator's routes load the adapter registry, a server-only module; the marker package is the kit's dependency.
const fromKit = createRequire(new URL('../../../../packages/kit/package.json', import.meta.url))
vi.doMock(fromKit.resolve('server-only'), () => ({}))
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
async function sweepAt(
    now: Date,
    app?: { timeZone: string | undefined },
    listMembers: () => Promise<unknown[]> = async () => [],
    admins = vi.fn(async () => 1),
    withTenant?: DbPort['withTenant'],
) {
    const { db, tenantId, orgId } = await desk()
    const ctx = {
        db: { ...db, now: () => now, ...(withTenant && { withTenant }) },
        auth: { listMembers },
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

    test("begins at the team's midnight, not at UTC's", async () => {
        const { orgId } = await desk()
        await setZone('America/Chicago')
        // Chicago's 27 November begins at 06:00 UTC.
        const [before] = await tickets(orgId, new Date('2026-11-27T05:59:00Z'))
        const [after] = await tickets(orgId, new Date('2026-11-27T06:01:00Z'))
        await sweepAt(NIGHT)
        expect(await statusOf(before!)).toBe('resolved')
        expect(await statusOf(after!)).toBe('pending')
    })
})

test('a member list that cannot be read fails the run before it changes anything, so nothing is closed untold', async () => {
    const { orgId } = await desk()
    const [id] = await tickets(orgId, new Date(Date.now() - 40 * DAY_MS))
    const unavailable = async () => {
        throw new Error('the identity provider did not answer')
    }
    await expect(sweepAt(new Date(), undefined, unavailable)).rejects.toThrow('did not answer')
    expect(await statusOf(id!)).toBe('pending')
})

test('a batch that fails after others were closed still tells what they closed, and fails the run', async () => {
    const { db, orgId } = await desk()
    await tickets(orgId, new Date(Date.now() - 40 * DAY_MS), 150)
    let calls = 0
    // The team's zone, the first batch, then the one that fails.
    const failing = (async (...asked: Parameters<DbPort['withTenant']>) => {
        calls += 1
        if (calls === 3) throw new Error('the connection dropped')
        return db.withTenant(...asked)
    }) as DbPort['withTenant']
    const admins = vi.fn(async () => 1)
    await expect(sweepAt(new Date(), undefined, undefined, admins, failing)).rejects.toThrow('the connection dropped')
    expect(admins).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: { count: 100 } }))
})

test('a run is bounded: what it leaves is the next one’s, and each says what it closed', async () => {
    const { orgId } = await desk()
    await tickets(orgId, new Date(Date.now() - 40 * DAY_MS), 2001)
    const counts = async () => (await sweepAt(new Date())).mock.calls.map((call: unknown[]) => call[0])
    expect(await counts()).toEqual([expect.objectContaining({ payload: { count: 2000 } })])
    expect(await counts()).toEqual([expect.objectContaining({ payload: { count: 1 } })])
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

// Last in the file: it moves the world's clock.
test("after the Simulator's clock moves, a ticket set waiting a day ago is left alone", async () => {
    const { db, tenantId, orgId } = await desk()
    const { simulatorPOST } = await import('@sssb/kit/server-lib/simulator-routes')
    const { createTicket, updateTicket } = await import('../domain/db/tickets')
    const clock = async (body: object) => {
        const request = new Request('http://localhost/api/simulator/clock', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
        expect((await simulatorPOST(request, { params: Promise.resolve({ path: ['clock'] }) })).status).toBe(200)
    }
    const open = async (status?: 'pending') => {
        const input = { tenantId, fallbackSlug: 'northwind', orgId, subject: 'Waiting', body: '', status }
        return (await createTicket(db, input)).id
    }
    const wait = async (id: string) => {
        await updateTicket(db, tenantId, orgId, id, { status: 'pending' })
        return id
    }
    try {
        await clock({ action: 'advance', deltaMs: 31 * DAY_MS })
        const setWaiting = await wait(await open())
        const openedWaiting = await open('pending')
        await clock({ action: 'advance', deltaMs: DAY_MS })
        expect([await statusOf(setWaiting), await statusOf(openedWaiting)]).toEqual(['pending', 'pending'])

        // The same moves do reach the sweep: a month on, both have waited long enough, and it dates what it closes.
        await clock({ action: 'advance', deltaMs: 31 * DAY_MS })
        expect([await statusOf(setWaiting), await statusOf(openedWaiting)]).toEqual(['resolved', 'resolved'])
        const { updated_at } = await db
            .getDb()
            .selectFrom('tickets')
            .select('updated_at')
            .where('id', '=', setWaiting)
            .executeTakeFirstOrThrow()
        expect(new Date(updated_at).getTime()).toBeGreaterThan(Date.now() + 62 * DAY_MS)
    } finally {
        await clock({ action: 'reset' })
    }
}, 60_000)
