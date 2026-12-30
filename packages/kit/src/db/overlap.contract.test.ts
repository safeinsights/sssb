import { createHash } from 'node:crypto'
import { type Kysely, type RawBuilder, sql, type Transaction } from 'kysely'
import { personalData } from '@sssb/app-config/personal-data'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { EMULATED_ARNS } from '../adapters/real/contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from '../adapters/real/contract-postgres'
import { createRealDb } from '../adapters/real/db'
import { createRealDataApiDb } from '../adapters/real/db-data-api'
import { RdsDataEmulator } from '../adapters/real/rds-data-emulator'
import type { AnyAppPersonalData } from '../core/personal-data'
import { InvalidTransitionError } from '../core/state-machine'
import type { DbPort } from '../ports/db'
import { claimDeviceLogin, decideDeviceLogin, insertDeviceLogin, pollDeviceLoginRow } from './device-logins'
import { recordJobStatus, submitJob } from './jobs'
import { claimPersonalDataRequest, openPersonalDataRequest } from './personal-data'
import { runDueSchedules } from './schedules'
import type { DB } from './schema'
import { directoryAuth, memoryStorage, runErasure } from '../testing/erase-person'
import {
    createEndpoint,
    enqueueWebhookEventIn,
    enqueueWebhookEventsIn,
    runDueDeliveries,
    updateEndpoint,
} from './webhooks'

/*
 * TWO WORKERS ON ONE ROW, ON REAL POSTGRES. Ticks overlap, a webhook is redelivered while its first run is open, a
 * command-line tool polls twice: each of these paths promises that only one of the two acts. The simulated database is
 * one connection, so its transactions never overlap and a lock taken out of one of them fails no test there. Here the
 * overlap is certain rather than likely: `overlapping` holds the row on a connection of its own, starts both workers,
 * waits until Postgres says both are waiting on a lock, and only then lets go. So each case fails every time, not now
 * and then, when its row lock (`family.lockRow`) or its one-statement claim goes.
 *
 * The erasure's cases are its `lock` hook's: an app's change and a person's erasure that want two rows in opposite orders,
 * and a hook that moves the erasure's own transaction.
 *
 * Through the `pg` driver and through the RDS Data API driver (its emulator), each over a database of its own.
 */

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')
const NOW = new Date('2026-12-20T12:00:00.000Z')

let server: ContractServer
const closing: (() => Promise<unknown>)[] = []

beforeAll(async () => {
    server = await startContractServer('sssb-overlap')
}, 120_000)

afterAll(async () => {
    for (const close of closing.reverse()) await close()
    await server?.stop()
})

interface World {
    db: DbPort
    /** The server's superuser on the same database: it holds rows, and reads what waits on them. */
    observer: Kysely<DB>
    tenantId: string
    orgId: string
}

async function prepare(database: string): Promise<World & { owner: DbPort }> {
    await server.recreateDatabase(database)
    const owner = createRealDb(server.urlFor(database), CONTRACT_SSL)
    closing.push(() => owner.getDb().destroy())
    await owner.migrateToLatest()
    const observer = server.connectAsSuperuser(database)
    closing.push(() => observer.destroy())
    const { id: tenantId } = await observer
        .insertInto('tenants')
        .values({ slug: 'harbor', name: 'Harbor' })
        .returning('id')
        .executeTakeFirstOrThrow()
    const { id: orgId } = await observer
        .insertInto('organizations')
        .values({ tenant_id: tenantId, slug: 'depot', name: 'Depot' })
        .returning('id')
        .executeTakeFirstOrThrow()
    return { db: owner, owner, observer, tenantId, orgId }
}

/** Until Postgres says `count` connections to this database are waiting on a lock. */
const waitingOnLocks = (observer: Kysely<DB>, count: string) =>
    expect
        .poll(
            async () =>
                (
                    await sql<{ n: string }>`
                        SELECT count(*) AS n FROM pg_stat_activity
                        WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(observer)
                ).rows[0]!.n,
            { timeout: 15_000, interval: 25, message: `${count} waiting on a held row` },
        )
        .toBe(count)

/** Runs `worker` twice at once, both having met the row `hold` locks before either may go on. */
async function overlapping<T>(
    observer: Kysely<DB>,
    hold: (trx: Transaction<DB>) => Promise<unknown>,
    worker: () => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
    let both: Promise<PromiseSettledResult<T>[]> | undefined
    try {
        await observer.transaction().execute(async (trx) => {
            await hold(trx)
            both = Promise.allSettled([worker(), worker()])
            await waitingOnLocks(observer, '2')
        })
    } catch (error) {
        // The row is let go by now: both workers end before the next case, and one that threw says why they never met.
        const thrown = ((await both) ?? []).flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
        if (thrown.length > 0)
            throw new AggregateError(thrown, `the workers did not meet: ${thrown[0]}`, { cause: error })
        throw error
    }
    return both!
}

/** What both workers answered; one that threw fails the test with its error. */
const values = <T>(settled: PromiseSettledResult<T>[]): T[] =>
    settled.map((result) => {
        if (result.status === 'rejected') throw result.reason
        return result.value
    })

async function deliveryIsPostedOnce({ db, observer, tenantId, orgId }: World): Promise<void> {
    await createEndpoint(db, {
        tenantId,
        orgId,
        url: 'https://depot.example.test/in',
        eventKinds: ['docket.filed'],
        secret: 'whsec_depot',
        createdBy: 'fixture-lead',
    })
    await db.withTenant(tenantId, (trx) =>
        enqueueWebhookEventIn(
            db,
            trx,
            { orgId, kind: 'docket.filed', payload: { docketId: 'd1', label: 'd1', orgId } },
            NOW,
        ),
    )
    let posts = 0
    const drained = values(
        await overlapping(
            observer,
            (trx) => trx.selectFrom('webhook_deliveries').select('id').forUpdate().execute(),
            () =>
                runDueDeliveries(db, NOW, () => {
                    posts += 1
                    return { delivered: true, status: 200 }
                }),
        ),
    )
    expect(posts).toBe(1)
    expect(drained.map((result) => result.delivered).sort()).toEqual([0, 1])
    const row = await observer
        .selectFrom('webhook_deliveries')
        .select(['status', 'attempt_count'])
        .executeTakeFirstOrThrow()
    expect(row).toEqual({ status: 'delivered', attempt_count: 1 })
}

/** Two people take the same kind away at once: the second is judged against what the first left, and changed nothing. */
async function kindsAreChangedInTurn({ db, observer, tenantId, orgId }: World): Promise<void> {
    const { id } = await createEndpoint(db, {
        tenantId,
        orgId,
        url: 'https://kinds.example.test/in',
        eventKinds: ['docket.filed', 'job.status_changed'],
        secret: 'whsec_kinds',
        createdBy: 'fixture-lead',
    })
    const recorded: unknown[] = []
    values(
        await overlapping(
            observer,
            (trx) => trx.selectFrom('webhook_endpoints').select('id').where('id', '=', id).forUpdate().execute(),
            () =>
                updateEndpoint(db, tenantId, id, { eventKinds: ['docket.filed'] }, async (_trx, { kinds }) => {
                    recorded.push(kinds)
                }),
        ),
    )
    expect(recorded).toEqual([{ added: [], removed: ['job.status_changed'] }])
    await observer.deleteFrom('webhook_endpoints').where('id', '=', id).execute()
}

/** Two bounded ticks at once over several endpoints' backlogs, which each takes in turns of its own: every row once. */
async function backlogIsPostedOnce({ db, observer, tenantId, orgId }: World): Promise<void> {
    await observer.deleteFrom('webhook_deliveries').execute()
    for (const name of ['second', 'third']) {
        await createEndpoint(db, {
            tenantId,
            orgId,
            url: `https://${name}.example.test/in`,
            eventKinds: ['docket.filed'],
            secret: `whsec_${name}`,
            createdBy: 'fixture-lead',
        })
    }
    const events = Array.from({ length: 20 }, (_, i) => ({
        orgId,
        kind: 'docket.filed' as const,
        payload: { docketId: `d${i}`, label: `d${i}`, orgId },
    }))
    const queued = await db.withTenant(tenantId, (trx) => enqueueWebhookEventsIn(db, trx, events, NOW))
    expect(queued).toBe(60)
    const posted: string[] = []
    const drained = values(
        await overlapping(
            observer,
            (trx) => trx.selectFrom('webhook_deliveries').select('id').forUpdate().execute(),
            () =>
                runDueDeliveries(
                    db,
                    NOW,
                    ({ deliveryId }) => {
                        posted.push(deliveryId)
                        return { delivered: true, status: 200 }
                    },
                    { maxItems: 100, deadline: Number.MAX_SAFE_INTEGER },
                ),
        ),
    )
    expect(posted).toHaveLength(60)
    expect(new Set(posted).size).toBe(60)
    expect(drained.reduce((sum, result) => sum + result.delivered, 0)).toBe(60)
    const rows = await observer.selectFrom('webhook_deliveries').select(['status', 'attempt_count']).execute()
    expect(rows.every((row) => row.status === 'delivered' && row.attempt_count === 1)).toBe(true)
}

async function scheduleSpawnsOnce({ db, observer, tenantId, orgId }: World): Promise<void> {
    const schedule = await observer
        .insertInto('job_schedules')
        .values({
            tenant_id: tenantId,
            org_id: orgId,
            kind: 'digest-email',
            spec: { type: 'weekly', utcDay: 1, atUtcHour: 13, atUtcMinute: 0 },
            next_run_at: new Date(NOW.getTime() - 60_000),
            enabled: true,
            created_by: 'contract',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    const started: string[] = []
    const drained = values(
        await overlapping(
            observer,
            (trx) => trx.selectFrom('job_schedules').select('id').where('id', '=', schedule.id).forUpdate().execute(),
            () => runDueSchedules(db, { start: async (job) => void started.push(job.id) }, NOW),
        ),
    )
    expect(started).toHaveLength(1)
    expect(drained.map((result) => result.spawned).sort()).toEqual([0, 1])
    expect(drained.map((result) => result.failed)).toEqual([0, 0])
}

async function jobIsMovedOnce({ db, observer, tenantId, orgId }: World): Promise<void> {
    const { id } = await submitJob(
        db,
        { start: async () => undefined },
        { tenantId, orgId, kind: 'flaky-dockets', payload: {} },
    )
    const settled = await overlapping(
        observer,
        (trx) => trx.selectFrom('jobs').select('id').where('id', '=', id).forUpdate().execute(),
        () => recordJobStatus(db, tenantId, id, 'running'),
    )
    expect(settled.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    const lost = settled.find((result) => result.status === 'rejected')
    expect(lost?.reason).toBeInstanceOf(InvalidTransitionError)
    const timeline = await observer
        .selectFrom('job_status_changes')
        .select('status')
        .where('job_id', '=', id)
        .where('status', '=', 'running')
        .execute()
    expect(timeline).toHaveLength(1)
}

async function devicePollsAreJudgedInTurn({ db, observer, tenantId, orgId }: World): Promise<void> {
    const deviceHash = hashOf('device')
    const userHash = hashOf('user')
    expect(
        await insertDeviceLogin(db, {
            tenantId,
            deviceHash,
            userHash,
            label: 'cli',
            networkKey: null,
            intervalSeconds: 5,
            lifetimeMs: 600_000,
        }),
    ).toBe('stored')
    const hold = (trx: Transaction<DB>) =>
        trx.selectFrom('device_logins').select('id').where('device_code_hash', '=', deviceHash).forUpdate().execute()

    // The second poll sees the first one's time, so it is told to slow down.
    const polls = values(await overlapping(observer, hold, () => pollDeviceLoginRow(db, tenantId, deviceHash)))
    expect(polls.map((poll) => poll.state).sort()).toEqual(['pending', 'slow-down'])

    // Two polls that both saw the approval: one collects it.
    expect(
        await decideDeviceLogin(db, tenantId, userHash, {
            approve: true,
            orgId,
            userId: 'fixture-lead',
            tokenLabel: 'cli',
            expiresInDays: null,
            secondFactor: false,
        }),
    ).toBe(true)
    const approved = await pollDeviceLoginRow(db, tenantId, deviceHash)
    if (approved.state !== 'approved') throw new Error(`the poll answered ${approved.state}`)
    const claims = values(await overlapping(observer, hold, () => claimDeviceLogin(db, tenantId, approved.id)))
    expect(claims.sort()).toEqual([false, true])
}

async function personalDataRunIsClaimedOnce({ db, observer, tenantId }: World): Promise<void> {
    const { request } = await openPersonalDataRequest(db, tenantId, {
        kind: 'export',
        subjectUserId: 'fixture-lead',
        subjectEmails: [],
        requestedBy: 'fixture-lead',
    })
    const claims = values(
        await overlapping(
            observer,
            (trx) =>
                trx
                    .selectFrom('personal_data_requests')
                    .select('id')
                    .where('id', '=', request.id)
                    .forUpdate()
                    .execute(),
            () =>
                claimPersonalDataRequest(db, tenantId, request.id, {
                    state: 'requested',
                    now: NOW,
                    leaseUntil: new Date(NOW.getTime() + 60_000),
                    countAttempt: true,
                }),
        ),
    )
    expect(claims.filter((claim) => claim !== null)).toHaveLength(1)
    const row = await observer
        .selectFrom('personal_data_requests')
        .select('attempts')
        .where('id', '=', request.id)
        .executeTakeFirstOrThrow()
    expect(row.attempts).toBe(1)
}

/**
 * An app's change locks the later of two dockets a person opened, then wants the earlier; their whole erasure starts in
 * between, and waits on one of the two before the change goes on. Answers the Postgres code each ended with, if it failed,
 * and the erasure.
 */
async function changeMeetsErasure({ db, observer, tenantId, orgId }: World, lock: AnyAppPersonalData['lock']) {
    personSerial += 1
    const personId = `fixture-mover-${personSerial}`
    const [earlier, later] = await observer
        .insertInto('dockets')
        .values(
            [2, 1].map((minutes) => ({
                tenant_id: tenantId,
                org_id: orgId,
                label: 'Rope',
                body: '',
                created_by_user_id: personId,
                created_at: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
            })),
        )
        .returning('id')
        .execute()
    // The code of what the erasure's own transaction last failed with: its run records only the step's.
    let refused: string | undefined
    const watched: DbPort = {
        ...db,
        withTenant: (tenant, fn, work) =>
            db.withTenant(tenant, fn, work).catch((error: { code?: string }) => {
                refused = error.code ?? String(error)
                throw error
            }),
    }
    const { policy, tables, noPersonalData, covers } = personalData
    let erasing: ReturnType<typeof runErasure> | undefined
    const change = await db
        .withTenant(tenantId, async (trx) => {
            await trx.selectFrom('dockets').select('id').where('id', '=', later!.id).forUpdate().execute()
            erasing = runErasure(watched, {
                tenantId,
                orgId,
                personId,
                auth: directoryAuth([
                    { account: { id: personId, name: null, emails: [] }, tenantSlug: 'harbor', memberships: [] },
                ]),
                storage: memoryStorage(new Map()),
                inventory: { policy, tables, noPersonalData, covers, ...(lock && { lock }) },
                appContext: async () => undefined,
            })
            await waitingOnLocks(observer, '1')
            await trx.updateTable('dockets').set({ label: 'Twine' }).where('id', '=', earlier!.id).execute()
        })
        .then(
            () => undefined,
            (error: { code?: string }) => error.code ?? String(error),
        )
    const erasure = await erasing!
    const rows = await observer
        .selectFrom('dockets')
        .select(['label', 'created_by_user_id'])
        .where('id', 'in', [earlier!.id, later!.id])
        .orderBy('created_at')
        .execute()
    return { change, refused, erasure, personId, rows }
}
let personSerial = 0

async function changeAndErasureBothFinish(world: World): Promise<void> {
    const { change, refused, erasure, rows } = await changeMeetsErasure(world, personalData.lock)
    expect({ change, refused }).toEqual({ change: undefined, refused: undefined })
    expect(erasure).toMatchObject({ runs: ['settling', 'done'], state: 'done' })
    expect(rows.map((row) => row.label)).toEqual(['Twine', 'Rope'])
    for (const row of rows) expect(row.created_by_user_id).toMatch(/^erased:/)
}

/** Which of the two Postgres aborts is a matter of who has waited out `deadlock_timeout`, so either will do, never both. */
async function oneIsAbortedWithoutTheHook(world: World): Promise<void> {
    const { change, refused, erasure } = await changeMeetsErasure(world, undefined)
    expect([change, refused].filter((code) => code !== undefined)).toEqual(['40P01'])
    // The erasure is tried again whichever it was; an app's change is not.
    expect(erasure.state).toBe('done')
}

/**
 * A `lock` hook whose statement moves its transaction to another tenant, or to another role, in a form the guard on its
 * statements does not catch. Asked for the request before the hook, an erasure in another tenant would match no row and
 * still end `done`, and one in another role would erase the rows as that role.
 */
async function movedTransactionIsRefused(world: World, moved: RawBuilder<unknown>, why: string): Promise<void> {
    const { db, observer, tenantId, orgId } = world
    personSerial += 1
    const personId = `fixture-mover-${personSerial}`
    await observer
        .insertInto('dockets')
        .values({ tenant_id: tenantId, org_id: orgId, label: 'Rope', body: '', created_by_user_id: personId })
        .execute()
    const { policy, tables, noPersonalData, covers } = personalData
    const erasure = await runErasure(db, {
        tenantId,
        orgId,
        personId,
        auth: directoryAuth([
            { account: { id: personId, name: null, emails: [] }, tenantSlug: 'harbor', memberships: [] },
        ]),
        storage: memoryStorage(new Map()),
        inventory: { policy, tables, noPersonalData, covers, lock: ({ trx }) => moved.execute(trx) },
        appContext: async () => undefined,
    })
    expect(erasure).toMatchObject({ state: 'running', hookError: null, databaseError: expect.stringContaining(why) })
    expect(new Set(erasure.runs)).toEqual(new Set(['failed (step-4.lock)']))
    const named = await observer.selectFrom('dockets').select('id').where('created_by_user_id', '=', personId).execute()
    expect(named).toHaveLength(1)
}

describe.each(['pg', 'data-api'] as const)('two workers on one row, through the %s driver', (driver) => {
    let world: World

    beforeAll(async () => {
        const database = driver === 'pg' ? 'sssb_overlap_pg' : 'sssb_overlap_data_api'
        world = await prepare(database)
        if (driver === 'pg') return
        const emulator = new RdsDataEmulator(server.urlFor(database))
        closing.push(() => emulator.close())
        const db = createRealDataApiDb({
            resourceArn: EMULATED_ARNS.resourceArn,
            secretArn: EMULATED_ARNS.secretArn,
            database,
            client: emulator,
        })
        closing.push(() => db.getDb().destroy())
        world = { ...world, db }
    }, 120_000)

    test("two changes of one endpoint's kinds are judged in turn", () => kindsAreChangedInTurn(world))
    test('two ticks post a due webhook delivery once', () => deliveryIsPostedOnce(world))
    test('two ticks post a backlog of several endpoints once each', () => backlogIsPostedOnce(world))
    test('two ticks spawn a due schedule once', () => scheduleSpawnsOnce(world))
    test('two reports of one job status move it once, and the other is refused', () => jobIsMovedOnce(world))
    test('two polls of one device login are judged in turn, and one collects it', () =>
        devicePollsAreJudgedInTurn(world))
    test('two runs of one personal-data request: one claims it', () => personalDataRunIsClaimedOnce(world))
    test("an app's change and an erasure that want two rows in opposite orders both finish, with the lock hook", () =>
        changeAndErasureBothFinish(world))
    test('a lock hook that moves its transaction to another tenant fails the erasure, which never ends done', () =>
        movedTransactionIsRefused(
            world,
            sql`SELECT 1 AS one, set_config('app.current_tenant', gen_random_uuid()::text, true) AS moved`,
            'moved to another tenant by the `lock` hook',
        ))
    test('a lock hook that moves its transaction to another role fails the erasure, which never ends done', () =>
        movedTransactionIsRefused(
            world,
            sql`SELECT 1 AS one, set_config('role', 'none', true) AS moved`,
            'the `lock` hook moved its transaction to another role',
        ))
    test('without the lock hook, Postgres aborts one of the two for a deadlock', () =>
        oneIsAbortedWithoutTheHook(world))
})
