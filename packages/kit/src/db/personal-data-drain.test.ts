import { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import type { DbPort } from '../ports/db'
import { DatabaseUnavailableError } from '../ports/errors'
import { family } from './family'
import { migrateRegistryToLatest } from './migrate'
import { migrations } from './migrations'
import type { PersonalDataRequestState } from './personal-data'
import { PERSONAL_DATA_OVERDUE_MS, runDuePersonalDataRequests } from './personal-data-drain'
import type { DB } from './schema'

// The drain's listing and its bound on pglite; the fairness it inherits is ./drain-budget.test.ts's. What runs a
// request is a recording stub here (the service's own tests run the real one).
let db: Kysely<DB>
let port: DbPort
const tenants: Record<string, string> = {}

const T0 = new Date('2026-12-01T12:00:00.000Z')
const PAST = new Date(T0.getTime() - 60_000)

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    for (const slug of ['harbor', 'lakeside']) {
        const tenant = await db
            .insertInto('tenants')
            .values({ slug, name: slug })
            .returning('id')
            .executeTakeFirstOrThrow()
        tenants[slug] = tenant.id
    }
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
})

afterAll(async () => {
    await db.destroy()
})

beforeEach(async () => {
    await db.deleteFrom('personal_data_requests').execute()
})

let person = 0
async function request(
    tenant: string,
    state: PersonalDataRequestState,
    nextRunAt: Date | null,
    kind: 'erase' | 'export' = 'erase',
): Promise<string> {
    person += 1
    const row = await db
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenants[tenant]!,
            kind,
            state,
            subject_user_id: `fixture-person-${person}`,
            requested_by: 'fixture-steward',
            next_run_at: nextRunAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

/** A run that records what it was asked to run, and answers `failed` for the ids in `failing`. */
function recorder(failing: readonly string[] = [], throwing: readonly string[] = []) {
    const ran: [string, string][] = []
    return {
        ran,
        run: async (tenantId: string, requestId: string) => {
            ran.push([tenantId, requestId])
            if (throwing.includes(requestId)) throw new Error('boom')
            return failing.includes(requestId) ? ('failed' as const) : ('ran' as const)
        },
    }
}

describe('runDuePersonalDataRequests', () => {
    it('starts every due erase and export request of every tenant, and nothing else', async () => {
        const due = [
            await request('harbor', 'held', PAST),
            await request('harbor', 'running', PAST),
            await request('harbor', 'blocked', T0),
            await request('lakeside', 'settling', PAST),
            // An export to make, one whose run failed, and a done one whose copy's time is up.
            await request('harbor', 'requested', PAST, 'export'),
            await request('harbor', 'running', PAST, 'export'),
            await request('lakeside', 'done', T0, 'export'),
            // A blocked one nobody asked for again (to cancel), and an ended one whose copies are still to delete.
            await request('harbor', 'blocked', PAST, 'export'),
            await request('harbor', 'expired', PAST, 'export'),
            await request('harbor', 'cancelled', PAST, 'export'),
        ]
        await request('harbor', 'held', new Date(T0.getTime() + 1)) // not yet
        await request('harbor', 'requested', PAST) // waits for approval
        await request('harbor', 'paused', PAST) // waits for an operator
        await request('harbor', 'running', null) // no next run: nothing to wait for (the service always sets one)
        await request('harbor', 'blocked', new Date(T0.getTime() + 1), 'export') // the person may still ask again
        await request('harbor', 'done', new Date(T0.getTime() + 1), 'export') // its copy is still kept
        await request('harbor', 'expired', null, 'export') // finished, its copies deleted
        await request('harbor', 'cancelled', null, 'export') // finished, its copies deleted
        const { ran, run } = recorder()
        const result = await runDuePersonalDataRequests(port, T0, run, undefined, ['erase', 'export'])
        expect(ran.map(([, id]) => id).sort()).toEqual([...due].sort())
        expect(ran.find(([, id]) => id === due[3])![0]).toBe(tenants['lakeside'])
        expect(ran.find(([, id]) => id === due[6])![0]).toBe(tenants['lakeside'])
        expect(result).toEqual({
            ran: 10,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
            overdue: 0,
            closedBeforeListing: false,
        })
    })

    it('starts only the kinds it is asked for: the tick runs erasures before the replay and exports after it', async () => {
        const erase = await request('harbor', 'held', PAST)
        const settling = await request('lakeside', 'settling', PAST)
        const make = await request('harbor', 'requested', PAST, 'export')
        const expire = await request('lakeside', 'done', PAST, 'export')

        const erasures = recorder()
        expect(await runDuePersonalDataRequests(port, T0, erasures.run, undefined, ['erase'])).toEqual({
            ran: 2,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
            overdue: 0,
            closedBeforeListing: false,
        })
        expect(erasures.ran.map(([, id]) => id).sort()).toEqual([erase, settling].sort())

        const exports = recorder()
        expect(await runDuePersonalDataRequests(port, T0, exports.run, undefined, ['export'])).toMatchObject({ ran: 2 })
        expect(exports.ran.map(([, id]) => id).sort()).toEqual([make, expire].sort())
    })

    it('counts a failed run, and a run that throws, without stopping the others', async () => {
        const failing = await request('harbor', 'running', PAST)
        const throwing = await request('harbor', 'running', PAST)
        await request('lakeside', 'held', PAST)
        const { ran, run } = recorder([failing], [throwing])
        const result = await runDuePersonalDataRequests(port, T0, run, undefined, ['erase', 'export'])
        expect(ran).toHaveLength(3)
        expect(result).toMatchObject({ ran: 1, failed: 2 })
    })

    it('stops at a run that meets the database unavailable, and throws it, rather than count it failed (#394)', async () => {
        for (let i = 0; i < 3; i++) await request('harbor', 'held', PAST)
        let runs = 0
        const run = async () => {
            runs += 1
            throw new DatabaseUnavailableError('throttled', 'fixture: throttled')
        }
        await expect(runDuePersonalDataRequests(port, T0, run, undefined, ['erase'])).rejects.toBeInstanceOf(
            DatabaseUnavailableError,
        )
        expect(runs, 'the requests after it are not run').toBe(1)
    })

    it('starts no more than its bound, one tenant in turn, and the rest stays due for the next tick', async () => {
        for (let i = 0; i < 3; i++) await request('harbor', 'held', PAST)
        await request('lakeside', 'held', PAST)
        const { ran, run } = recorder()
        const result = await runDuePersonalDataRequests(
            port,
            T0,
            run,
            { maxItems: 2, deadline: Number.POSITIVE_INFINITY, random: () => 0 },
            ['erase'],
        )
        expect(result).toMatchObject({ ran: 2, stoppedBy: 'items' })
        expect(result.deferred).toBeGreaterThan(0)
        // One of each tenant's: lakeside's single request is not left behind harbor's three.
        expect(new Set(ran.map(([tenantId]) => tenantId))).toEqual(new Set([tenants['harbor'], tenants['lakeside']]))
    })

    it('counts the due requests it lists that have been due a day or more, run or not (#485)', async () => {
        const day = (days: number) => new Date(T0.getTime() - days * PERSONAL_DATA_OVERDUE_MS)
        await request('harbor', 'held', day(2)) // a hold that ended two days ago, never run
        await request('lakeside', 'requested', day(1), 'export') // an export asked for a day ago, left for time
        await request('harbor', 'running', new Date(T0.getTime() - PERSONAL_DATA_OVERDUE_MS + 1)) // not quite a day
        await request('harbor', 'held', new Date(T0.getTime() + 1)) // not yet due
        const { run } = recorder()
        const result = await runDuePersonalDataRequests(port, T0, run, undefined, ['erase', 'export'])
        expect(result).toMatchObject({ ran: 3, overdue: 2 })
        // Counted by kind, as the tick runs them.
        const erasures = await runDuePersonalDataRequests(port, T0, recorder().run, undefined, ['erase'])
        expect(erasures.overdue).toBe(1)
    })

    it('says its window closed before it listed a tenant only when it listed none, not when listing used it up (#485)', async () => {
        // Nothing due anywhere; listing the first tenant takes the whole window.
        let t = 0
        const slow: DbPort = {
            ...port,
            withTenant: (tenantId, fn) => {
                t = 1_000
                return port.withTenant(tenantId, fn)
            },
        }
        const listedSome = await runDuePersonalDataRequests(
            slow,
            T0,
            recorder().run,
            { maxItems: 10, deadline: 10, clock: () => t },
            ['erase'],
        )
        expect(listedSome).toMatchObject({ ran: 0, deferred: 0, stoppedBy: 'time', closedBeforeListing: false })
    })

    it('starts nothing once its window has passed', async () => {
        await request('harbor', 'held', PAST)
        const { ran, run } = recorder()
        const result = await runDuePersonalDataRequests(port, T0, run, { maxItems: 10, deadline: 0, clock: () => 1 }, [
            'erase',
            'export',
        ])
        expect(ran).toEqual([])
        expect(result).toEqual({
            ran: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: 'time',
            overdue: 0,
            closedBeforeListing: true,
        })
    })
})

describe('the export half (safeinsights/sssb#388)', () => {
    it("lists every due export in every tenant, one to make included: whether it may be made is its run's to say", async () => {
        const due = [
            await request('harbor', 'requested', PAST, 'export'),
            await request('harbor', 'running', PAST, 'export'),
            await request('harbor', 'done', PAST, 'export'),
            await request('harbor', 'blocked', PAST, 'export'),
            await request('harbor', 'cancelled', PAST, 'export'),
            await request('harbor', 'expired', PAST, 'export'),
            await request('lakeside', 'requested', PAST, 'export'),
        ]
        const { ran, run } = recorder()
        await runDuePersonalDataRequests(port, T0, run, undefined, ['export'])
        expect(ran.map(([, id]) => id).sort()).toEqual([...due].sort())
    })

    it("lists a done export whose person's erasure is running, though its copy's time is not up, and not one whose erasure is held", async () => {
        const later = new Date(T0.getTime() + 86_400_000)
        const insert = (kind: 'erase' | 'export', state: PersonalDataRequestState, subject: string, nextRunAt: Date) =>
            db
                .insertInto('personal_data_requests')
                .values({
                    tenant_id: tenants['harbor']!,
                    kind,
                    state,
                    subject_user_id: subject,
                    requested_by: 'fixture-steward',
                    next_run_at: nextRunAt,
                })
                .returning('id')
                .executeTakeFirstOrThrow()
        const erased = await insert('export', 'done', 'fixture-being-erased', later)
        await insert('erase', 'running', 'fixture-being-erased', later)
        await insert('export', 'done', 'fixture-on-hold', later)
        await insert('erase', 'held', 'fixture-on-hold', later)
        await insert('export', 'done', 'fixture-kept', later)
        // An early expiry whose move failed: backed off (`last_error` set), it waits for its next run like any failure.
        const backedOff = await insert('export', 'done', 'fixture-backed-off', later)
        await insert('erase', 'running', 'fixture-backed-off', later)
        await db
            .updateTable('personal_data_requests')
            .set({ last_error: 'export.expire' })
            .where('id', '=', backedOff.id)
            .execute()
        const { ran, run } = recorder()
        await runDuePersonalDataRequests(port, T0, run, undefined, ['export'])
        expect(ran.map(([, id]) => id)).toEqual([erased.id])
        // The erasure half lists no export.
        const erasures = recorder()
        await runDuePersonalDataRequests(port, T0, erasures.run, undefined, ['erase'])
        expect(erasures.ran).toEqual([])
    })
})
