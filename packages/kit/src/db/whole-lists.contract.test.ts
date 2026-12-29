import { randomUUID } from 'node:crypto'
import { type Kysely, sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { EMULATED_ARNS } from '../adapters/real/contract-data-api'
import { type ContractServer, startContractServer } from '../adapters/real/contract-postgres'
import { createRealDataApiDb } from '../adapters/real/db-data-api'
import type { RdsDataCommand } from '../adapters/real/rds-data-dialect'
import { RdsDataEmulator } from '../adapters/real/rds-data-emulator'
import type { DbPort } from '../ports/db'
import { DatabaseUnavailableError } from '../ports/errors'
import { markNotificationsRead } from './notifications'
import {
    addReplayTargets,
    advanceReplayScan,
    clearReplayProgress,
    dropReplayTargets,
    loggedRequestStates,
    readReplayProgress,
} from './personal-data-replay'
import { stepRestoreGuard } from './personal-token-restore-guard'
import type { DB } from './schema'
import { runDueDeliveries } from './webhooks'

/*
 * LISTS THE RDS DATA API CANNOT TAKE WHOLE (safeinsights/sssb#1355). It refuses a statement of more than 65,536
 * characters, an answer over 1 MiB and, by its batch operation's reference, a request over 4 MiB; `pg` has none of the
 * three. A list whose length a test names is past the size at which it used to fail, over the driver and its emulator on real Postgres.
 */

const DATABASE = 'sssb_whole_lists'
const MIB = 1024 * 1024
const PERSON = 'user_2abcdefghijklmnopqrstuvwxy'

let server: ContractServer
let emulator: RdsDataEmulator
let db: DbPort
/** A second server on the same database, whose calls are not watched. */
let other: DbPort
let observer: Kysely<DB>
let tenantId = ''
let orgId = ''

/** Every statement `db` sent: its text, the bytes of its request and of its answer. */
const sent: { sql: string; request: number; answer: number }[] = []
/** Run after each answer `db` gets, before the code under test does. */
let answered: (sql: string) => Promise<void> = async () => undefined

beforeAll(async () => {
    server = await startContractServer('sssb-whole-lists')
    await server.recreateDatabase(DATABASE)
    emulator = new RdsDataEmulator(server.urlFor(DATABASE))
    const portOver = (send: (command: RdsDataCommand) => Promise<unknown>) =>
        createRealDataApiDb({ ...EMULATED_ARNS, database: DATABASE, client: { send } })
    db = portOver(async (command) => {
        const answer = await emulator.send(command)
        if ('sql' in command.input) {
            const { records } = answer as { records?: unknown }
            const text = command.input.sql ?? ''
            sent.push({
                sql: text,
                request: Buffer.byteLength(JSON.stringify(command.input)),
                answer: Buffer.byteLength(JSON.stringify(records ?? [])),
            })
            await answered(text)
        }
        return answer
    })
    other = portOver((command) => emulator.send(command))
    await other.migrateToLatest()
    observer = server.connectAsSuperuser(DATABASE)
    tenantId = (
        await observer
            .insertInto('tenants')
            .values({ slug: 'harbor', name: 'Harbor' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    orgId = (
        await observer
            .insertInto('organizations')
            .values({ tenant_id: tenantId, slug: 'depot', name: 'Depot' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
}, 120_000)

afterAll(async () => {
    await observer?.destroy()
    await emulator?.close()
    await server?.stop()
})

beforeEach(() => {
    sent.length = 0
    answered = async () => undefined
})

const statements = (pattern: RegExp) => sent.filter((call) => pattern.test(call.sql))
const count = async (query: ReturnType<typeof sql<{ n: string }>>) => Number((await query.execute(observer)).rows[0]!.n)

/** Waits until one other session is waiting for a lock that the code under test holds. */
const oneWaits = (who: string) =>
    expect
        .poll(
            () =>
                count(sql`SELECT count(*) AS n FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'`),
            { timeout: 10_000, interval: 25, message: `${who} waiting` },
        )
        .toBe(1)

describe("the erasure replay's targets", () => {
    const TARGETS = /from "personal_data_replay_targets"/
    const address = 'a'.repeat(64)
    const target = (entry: unknown) => ({ requestId: randomUUID(), entry })
    const byId = (a: { requestId: string }, b: { requestId: string }) => (a.requestId < b.requestId ? -1 : 1)

    beforeEach(() => clearReplayProgress(other, tenantId))

    test('of very different sizes are read whole, once each, in order', async () => {
        // From one address to three hundred, and one entry of 1,500 (about 100 KB) among them.
        const targets = Array.from({ length: 2_500 }, (_, i) =>
            target({
                n: i,
                emails: Array.from({ length: i === 1_200 ? 1_500 : i % 25 === 0 ? 300 : 1 }, () => address),
            }),
        )
        await addReplayTargets(db, tenantId, 'plan', targets)
        sent.length = 0
        const read = await readReplayProgress(db, tenantId)
        expect(read.targets).toEqual([...targets].sort(byId).map((one) => ({ ...one, foundSealed: null })))
        expect(statements(TARGETS).length).toBeGreaterThan(2)
        for (const { answer } of statements(TARGETS)) expect(answer).toBeLessThan(MIB)
    })

    test('that are all quotes, which the answer escapes, still fit in it', async () => {
        // The most an answer can grow over what the database counts: every character one that JSON escapes.
        const targets = Array.from({ length: 400 }, () => target('"'.repeat(1_500)))
        await addReplayTargets(db, tenantId, 'plan', targets)
        sent.length = 0
        expect((await readReplayProgress(db, tenantId)).targets).toHaveLength(400)
        const pages = statements(TARGETS).map(({ answer }) => answer)
        expect(Math.max(...pages), 'a full page').toBeGreaterThan(MIB / 2)
        expect(Math.max(...pages)).toBeLessThan(MIB)
    })

    test('one larger than a page is read alone, and the read goes on', async () => {
        const targets = [1, 2, 3].map(() => target('b'.repeat(600 * 1024)))
        await addReplayTargets(db, tenantId, 'plan', targets)
        expect((await readReplayProgress(db, tenantId)).targets.map((one) => one.requestId)).toEqual(
            [...targets].sort(byId).map((one) => one.requestId),
        )
    })

    test('that fill a page exactly are read once each', async () => {
        const targets = Array.from({ length: 1_000 }, () => target({}))
        await addReplayTargets(db, tenantId, 'plan', targets)
        expect((await readReplayProgress(db, tenantId)).targets).toHaveLength(1_000)
    })

    test('a target added between two pages of a read waits for its end', async () => {
        const targets = Array.from({ length: 1_500 }, () => target({}))
        await addReplayTargets(db, tenantId, 'plan', targets)
        const late = target({ late: true })
        let adding: Promise<number> | undefined
        answered = async (text) => {
            if (adding || !TARGETS.test(text)) return
            adding = addReplayTargets(other, tenantId, 'plan', [late])
            await oneWaits('the other replay')
        }
        const { targets: read } = await readReplayProgress(db, tenantId)
        expect(await adding).toBe(1)
        expect(read).toHaveLength(1_500)
        expect(read.map((one) => one.requestId)).not.toContain(late.requestId)
    })

    test('5,000 matches are written in a few statements, each on its own target, with the scan’s position', async () => {
        const targets = Array.from({ length: 5_000 }, () => target({}))
        await addReplayTargets(db, tenantId, 'plan', targets)
        // Every target but the last thousand.
        const found = new Map(targets.slice(0, 4_000).map((one, i) => [one.requestId, `v1.sealed-${i}`]))
        sent.length = 0
        await advanceReplayScan(db, tenantId, async () => ({
            plan: 'plan',
            readIndex: 3,
            afterSealed: null,
            done: true,
            found,
        }))
        expect(statements(/update "?personal_data_replay_targets/i).length).toBeLessThanOrEqual(5)
        const { scan, targets: after } = await readReplayProgress(db, tenantId)
        expect(scan).toMatchObject({ readIndex: 3, done: true })
        expect(new Map(after.map((one) => [one.requestId, one.foundSealed]))).toEqual(
            new Map(targets.map((one) => [one.requestId, found.get(one.requestId) ?? null])),
        )
    })

    test('5,000 are dropped at once, and the scan goes with the last of them', async () => {
        const targets = Array.from({ length: 5_001 }, () => target({}))
        await addReplayTargets(db, tenantId, 'plan', targets)
        const ids = targets.map((one) => one.requestId)
        await dropReplayTargets(db, tenantId, ids.slice(0, 5_000))
        expect((await readReplayProgress(db, tenantId)).targets.map((one) => one.requestId)).toEqual(ids.slice(5_000))
        await dropReplayTargets(db, tenantId, ids)
        expect(await readReplayProgress(db, tenantId)).toEqual({ scan: null, targets: [] })
    })

    test('the states of 12,000 logged requests take three statements', async () => {
        await sql`INSERT INTO personal_data_requests (tenant_id, kind, state, pseudonym, requested_by)
            SELECT ${tenantId}::uuid, 'erase', 'done', 'erased:' || gen_random_uuid(), 'fixture-steward'
            FROM generate_series(1, 11000)`.execute(observer)
        const held = await observer.selectFrom('personal_data_requests').select('id').execute()
        const ids = [...held.map((row) => row.id), ...Array.from({ length: 1_000 }, () => randomUUID())]
        const read = await loggedRequestStates(db, tenantId, ids)
        expect(read!.states.size).toBe(11_000)
        expect(statements(/from "personal_data_requests"/)).toHaveLength(3)
        await observer.deleteFrom('personal_data_requests').execute()
        // Tens of seconds where the ids are cast again for each row (`family.idAmong`).
    }, 20_000)
})

describe('the restore guard of the personal tokens', () => {
    const mint = (many: number, label = 'token') =>
        sql`INSERT INTO personal_tokens (tenant_id, org_id, user_id, label, token_hash)
            SELECT ${tenantId}::uuid, ${orgId}::uuid, ${PERSON}, ${label},
                   md5(random()::text || g) || md5(random()::text || g)
            FROM generate_series(1, ${many}::int) g`.execute(observer)
    const live = () => count(sql`SELECT count(*) AS n FROM personal_tokens WHERE revoked_at IS NULL`)
    const revocations = () => count(sql`SELECT count(*) AS n FROM audit_events WHERE action = 'personal-token.revoked'`)
    const beat = async () =>
        Number((await observer.selectFrom('personal_token_restore_guard').select('beat').executeTakeFirst())?.beat ?? 0)
    const LISTING = /select .* from "personal_tokens"/i

    beforeEach(async () => {
        await sql`TRUNCATE personal_tokens, personal_token_restore_guard, audit_events`.execute(observer)
    })

    test('8,000 live tokens are all revoked, each with its audit row', async () => {
        await mint(8_000)
        // One that had expired, and one revoked before: neither was live.
        await sql`INSERT INTO personal_tokens
                (tenant_id, org_id, user_id, label, token_hash, created_at, expires_at, revoked_at, revoked_reason)
            VALUES (${tenantId}::uuid, ${orgId}::uuid, ${PERSON}, 'expired', repeat('e', 64),
                    now() - interval '2 days', now() - interval '1 day', NULL, NULL),
                   (${tenantId}::uuid, ${orgId}::uuid, ${PERSON}, 'revoked', repeat('f', 64),
                    now() - interval '2 days', NULL, now(), 'app')`.execute(observer)
        expect(await stepRestoreGuard(db, tenantId, 7)).toEqual({ kind: 'restored', beat: 8, revoked: 8_000 })
        expect(await revocations()).toBe(8_000)
        const left = await observer
            .selectFrom('personal_tokens')
            .select(['label', 'revoked_reason'])
            .where('label', '!=', 'token')
            .orderBy('label')
            .execute()
        expect(left).toEqual([
            { label: 'expired', revoked_reason: null },
            { label: 'revoked', revoked_reason: 'app' },
        ])
        expect(await live()).toBe(1)
    })

    test('a late batch that fails leaves every token live, no audit row and the counter where it was', async () => {
        await mint(8_000)
        let batches = 0
        answered = async (text) => {
            if (/update "personal_tokens"/i.test(text) && (batches += 1) === 3) throw new Error('cut off')
        }
        await expect(stepRestoreGuard(db, tenantId, 7)).rejects.toThrow('cut off')
        expect([await live(), await revocations(), await beat()]).toEqual([8_000, 0, 0])
        answered = async () => undefined
        expect(await stepRestoreGuard(db, tenantId, 7)).toMatchObject({ kind: 'restored', revoked: 8_000 })
        expect(await live()).toBe(0)
    })

    test('tokens revoked and minted by others between two batches: none is left live, and the batches end', async () => {
        await mint(5_000)
        let listings = 0
        answered = async (text) => {
            if (!LISTING.test(text)) return
            listings += 1
            if (listings !== 1) return
            // Committed after the first batch was listed: most of the rest revoked, and ten more minted.
            await sql`UPDATE personal_tokens SET revoked_at = now(), revoked_reason = 'app' WHERE id IN (
                SELECT id FROM personal_tokens ORDER BY id DESC LIMIT 1500)`.execute(observer)
            await mint(10, 'late')
        }
        const step = await stepRestoreGuard(db, tenantId, 7)
        expect(step).toMatchObject({ kind: 'restored', revoked: 3_510 })
        expect(await live()).toBe(0)
        expect(listings).toBeLessThan(6)
    })

    test('a token someone else revokes once it is listed waits for the batch, which revokes it', async () => {
        await mint(3)
        let theirs: Promise<unknown> | undefined
        answered = async (text) => {
            if (theirs || !LISTING.test(text)) return
            theirs = sql`UPDATE personal_tokens SET revoked_at = now(), revoked_reason = 'app'
                WHERE revoked_at IS NULL`.execute(observer)
            await oneWaits('the other revocation')
        }
        expect(await stepRestoreGuard(db, tenantId, 7)).toEqual({ kind: 'restored', beat: 8, revoked: 3 })
        await theirs
        const reasons = await observer.selectFrom('personal_tokens').select('revoked_reason').distinct().execute()
        expect(reasons).toEqual([{ revoked_reason: 'restore' }])
        expect(await revocations()).toBe(3)
    })

    test('20,000 revocations are noted in one step', async () => {
        await mint(20_000)
        await sql`UPDATE personal_tokens SET revoked_at = now(), revoked_reason = 'app'`.execute(observer)
        expect(await stepRestoreGuard(db, tenantId, null)).toEqual({ kind: 'noted', beat: 1, noted: 20_000 })
        expect(await stepRestoreGuard(db, tenantId, 1)).toEqual({ kind: 'clean', beat: 1 })
    })
})

describe('notices marked read by id', () => {
    test('12,000 at once, the person’s own unread ones alone', async () => {
        const notice = (recipient: string, many: number) =>
            sql`INSERT INTO notifications (tenant_id, org_id, recipient_user_id, kind, payload)
                SELECT ${tenantId}::uuid, ${orgId}::uuid, ${recipient}, 'org.invited', '{}'::jsonb
                FROM generate_series(1, ${many}::int)`.execute(observer)
        await notice(PERSON, 12_001)
        await notice('fixture-hand', 1)
        const all = await observer.selectFrom('notifications').select(['id', 'recipient_user_id']).execute()
        const mine = all.filter((row) => row.recipient_user_id === PERSON).map((row) => row.id)
        const theirs = all.find((row) => row.recipient_user_id !== PERSON)!.id
        const now = new Date('2026-12-29T12:00:00.000Z')
        sent.length = 0
        expect(await markNotificationsRead(db, tenantId, PERSON, now, [...mine.slice(1), theirs])).toBe(12_000)
        const unread = await observer.selectFrom('notifications').select('id').where('read_at', 'is', null).execute()
        expect(unread.map((row) => row.id).sort()).toEqual([mine[0]!, theirs].sort())
        // Far under the 4 MiB a request may hold.
        for (const { request } of statements(/update "notifications"/)) expect(request).toBeLessThan(MIB)
    }, 20_000)
})

describe('a delivery drain with no bound on its deliveries', () => {
    test('lists 10,000 due in a tenant, each once, and starts with the oldest', async () => {
        await sql`WITH endpoint AS (
                INSERT INTO webhook_endpoints (tenant_id, org_id, url, secret, event_kinds, created_by, enabled)
                VALUES (${tenantId}::uuid, ${orgId}::uuid, 'https://hooks.example.test', 's', '["docket.filed"]'::jsonb, ${PERSON}, true)
                RETURNING id)
            INSERT INTO webhook_deliveries (tenant_id, endpoint_id, event_kind, payload, next_attempt_at)
            SELECT ${tenantId}::uuid, endpoint.id, 'docket.filed', '{}'::jsonb,
                   timestamptz '2026-12-29T00:00:00Z' + (random() * 10000)::int * interval '1 millisecond'
            FROM endpoint, generate_series(1, 10000)`.execute(observer)
        const oldest = await observer
            .selectFrom('webhook_deliveries')
            .select('id')
            .orderBy('next_attempt_at')
            .orderBy('id')
            .limit(3)
            .execute()
        const now = new Date('2026-12-30T00:00:00.000Z')
        const posted: string[] = []
        const post = async ({ deliveryId }: { deliveryId: string }) => {
            posted.push(deliveryId)
            return { delivered: true }
        }
        // No budget at all, and the database lost at the fourth: what went out is the three oldest.
        await expect(
            runDueDeliveries(db, now, async (request) => {
                if (posted.length === 3) throw new DatabaseUnavailableError('resuming')
                return post(request)
            }),
        ).rejects.toThrow(DatabaseUnavailableError)
        expect(posted).toEqual(oldest.map((row) => row.id))
        // The fourth was claimed, so it is not due again yet: 9,996 are, all listed, and three more go before the deadline.
        posted.length = 0
        const budget = { maxItems: Number.POSITIVE_INFINITY, deadline: 3, clock: () => posted.length }
        expect(await runDueDeliveries(db, now, post, budget)).toMatchObject({
            delivered: 3,
            deferred: 9_993,
            stoppedBy: 'time',
        })
        for (const { answer } of statements(/"webhook_deliveries"/)) expect(answer).toBeLessThan(MIB)
    }, 60_000)
})
