import { createHash, randomUUID } from 'node:crypto'
import { ExecuteStatementCommand } from '@aws-sdk/client-rds-data'
import { type ExpressionBuilder, Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { openPglite, PGliteDialect } from '../fake/pglite-dialect'
import { EMULATED_ARNS } from './contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'
import { createRealDataApiDb } from './db-data-api'
import { dbPortFor } from './db-port'
import { statedTypes } from './rds-data-casts'
import type { RdsDataCommand } from './rds-data-dialect'
import { RdsDataEmulator } from './rds-data-emulator'
import type { DbPort } from '../../ports/db'
import { recordAuditEvent, recordAuditEventIn, recordAuditEventsIn } from '../../db/audit'
import { recordJobStatus, submitJob } from '../../db/jobs'
import { migrateToLatest } from '../../db/migrate'
import { insertNotification } from '../../db/notifications'
import { recordSighting } from '../../db/people-directory'
import { findAndTouchLivePersonalToken, findDeadPersonalToken, insertPersonalToken } from '../../db/personal-tokens'
import type { DB } from '../../db/schema'
import { recordFailedSignIn, recordSessionSignIn } from '../../db/sign-ins'
import { instantValue, integerValue, jsonTextValue, textValue, uuidValue } from '../../db/typed-value'
import { createEndpoint, enqueueWebhookEvent, enqueueWebhookEventsIn } from '../../db/webhooks'

/**
 * WHAT THE KIT'S OWN WRITES STORE, on every engine: the simulated database's, `pg` and the RDS Data API driver (its
 * emulator). A value one engine converts and another keeps shows nowhere else, since a unit test runs on the first
 * alone.
 *
 * And THAT THEIR CASTS ARE THE COLUMNS' OWN TYPES (safeinsights/sssb#1369): the writes that ride in an app's own changes
 * cast every value (../../db/typed-value.ts), and a cast to another type may convert one without a word. So each statement is
 * put to Postgres again without its casts, and what it infers must be what they say.
 */

const ENGINES = ['pglite', 'pg', 'the Data API'] as const

interface World {
    db: DbPort
    /** The login, which bypasses row-level security here: it reads what is stored. */
    login: Kysely<DB>
    tenantId: string
    orgId: string
}

const worlds = {} as Record<(typeof ENGINES)[number], World>
const closing: (() => Promise<unknown>)[] = []
/** Every statement the Data API driver has sent since a test emptied it, with how many parameters it had. */
const sent: { sql: string; parameters: number }[] = []
let server: ContractServer

async function seeded(db: DbPort, login: Kysely<DB>): Promise<World> {
    const { id: tenantId } = await login
        .insertInto('tenants')
        .values({ slug: 'harbor', name: 'Harbor' })
        .returning('id')
        .executeTakeFirstOrThrow()
    const { id: orgId } = await login
        .insertInto('organizations')
        .values({ tenant_id: tenantId, slug: 'depot', name: 'Depot' })
        .returning('id')
        .executeTakeFirstOrThrow()
    return { db, login, tenantId, orgId }
}

beforeAll(async () => {
    server = await startContractServer('sssb-kit-writes')
    closing.push(() => server.stop())
    const migrated = async (database: string) => {
        await server.recreateDatabase(database)
        const port = createRealDb(server.urlFor(database), CONTRACT_SSL)
        closing.push(() => port.getDb().destroy())
        await port.migrateToLatest()
        return port
    }
    const pg = await migrated('sssb_kit_writes')
    worlds.pg = await seeded(pg, pg.getDb())

    const database = 'sssb_kit_writes_data_api'
    const owner = await migrated(database)
    const emulator = new RdsDataEmulator(server.urlFor(database))
    closing.push(() => emulator.close())
    worlds['the Data API'] = await seeded(
        createRealDataApiDb({
            ...EMULATED_ARNS,
            database,
            client: {
                send(command: RdsDataCommand) {
                    if (command instanceof ExecuteStatementCommand) {
                        sent.push({ sql: command.input.sql!, parameters: command.input.parameters?.length ?? 0 })
                    }
                    return emulator.send(command)
                },
            },
        }),
        owner.getDb(),
    )

    const inProcess = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    closing.push(() => inProcess.destroy())
    await migrateToLatest(inProcess)
    worlds.pglite = await seeded(dbPortFor(inProcess), inProcess)
}, 180_000)

afterAll(async () => {
    for (const close of closing.reverse()) await close()
})

const runner = { start: async () => undefined }

describe.each(ENGINES)('a job’s payload on %s (safeinsights/sssb#1382)', (engine) => {
    /** The payload each of `kind`'s jobs holds, as Postgres writes it, the first attempt first. */
    const storedFor = async (jobId: string) => {
        const { rows } = await sql<{ payload: string }>`
            SELECT payload::text AS payload FROM jobs WHERE ${jobId}::uuid IN (id, retry_of) ORDER BY attempt
        `.execute(worlds[engine].login)
        return rows.map((row) => row.payload)
    }

    test.each<[string, unknown, string]>([
        ['an object', { note: '{"b": 1}', none: null, list: [] }, '{"list": [], "none": null, "note": "{\\"b\\": 1}"}'],
        ['an empty array', [], '[]'],
        ['an array of text', ['a', '{b}'], '["a", "{b}"]'],
        ['an array of objects', [{ a: 1 }], '[{"a": 1}]'],
        ['a string that is JSON text of an object', '{"b": 1}', '{"b": 1}'],
        ['a string that is JSON text of a string', '"text"', '"text"'],
        ['a string that is JSON text of null', 'null', 'null'],
        ['a number', 5, '5'],
        ['nothing', undefined, '{}'],
    ])('%s is stored as it is, and so is its retry’s', async (_what, payload, stored) => {
        const { db, tenantId, orgId } = worlds[engine]
        const { id } = await submitJob(db, runner, { tenantId, orgId, kind: 'flaky-dockets', payload })
        expect(await storedFor(id)).toEqual([stored])
        await recordJobStatus(db, tenantId, id, 'running')
        expect((await recordJobStatus(db, tenantId, id, 'failed')).retry).not.toBeNull()
        expect(await storedFor(id)).toEqual([stored, stored])
    })
})

const ACTOR = { actorUserId: 'user_ana', credential: { kind: 'api-token', id: 't-1' } } as const
/** Text that is SQL's, JSON's, an array's and the driver's own in one. */
const HOSTILE = `it's {"b": 1} {a,b} $1 :kp1 \\ é\n`

describe.each(ENGINES)('a value cast to its column’s type on %s', (engine) => {
    type Jobs = ExpressionBuilder<DB, 'jobs'>
    /** What a jobs row holds of the columns under test, as Postgres prints it. */
    const stored = async (values: (eb: Jobs) => Record<string, unknown>) => {
        const { db, login, tenantId } = worlds[engine]
        const { id } = await db.withTenant(tenantId, (trx) =>
            trx
                .insertInto('jobs')
                .values((eb) => ({ tenant_id: tenantId, kind: 'k', payload: '{}', ...values(eb) }) as never)
                .returning('id')
                .executeTakeFirstOrThrow(),
        )
        const { rows } = await sql<{ row: string }>`
            SELECT concat_ws(' | ', coalesce(org_id::text, 'NULL'), coalesce(requested_by, 'NULL'), attempt,
                coalesce(run_after::text, 'NULL'), payload) AS row FROM jobs WHERE id = ${id}::uuid
        `.execute(login)
        return rows[0]!.row
    }

    test.each<[string, string, unknown, (eb: Jobs, value: never) => unknown]>([
        ['a null uuid', 'org_id', null, uuidValue],
        ['a null text', 'requested_by', null, textValue],
        ['an empty text', 'requested_by', '', textValue],
        ['a hostile text', 'requested_by', HOSTILE, textValue],
        ['the largest integer', 'attempt', 2_147_483_647, integerValue],
        ['a null instant', 'run_after', null, instantValue],
        ['a Date', 'run_after', new Date('2026-10-02T19:02:01.123Z'), instantValue],
        ['an instant to the microsecond', 'run_after', '2026-10-02T19:02:01.123456Z', instantValue],
        ['an instant with an offset', 'run_after', '2026-10-02 19:02:01.5+05:30', instantValue],
        ['JSON holding a JSON-looking string', 'payload', { note: HOSTILE, none: null, list: [] }, jsonTextValue],
        ['a string that is JSON text', 'payload', '{"b": [1.10, null]}', jsonTextValue],
    ])('%s is stored as it is without the cast', async (_what, column, value, cast) => {
        const uncast = await stored(() => ({ [column]: value }))
        expect(await stored((eb) => ({ [column]: cast(eb, value as never) }))).toBe(uncast)
    })

    test('the kit’s own writes store what they were handed', async () => {
        const { db, login, tenantId, orgId } = worlds[engine]
        const instant = new Date('2031-01-02T03:04:05.678Z')
        const detail = { note: '{"b": 1}', none: null, list: [] }
        const subjectId = randomUUID()
        const bare = { orgId, actorUserId: 'user_ana', action: 'docket.filed', subjectType: 'Docket' }
        const event = { ...bare, ...ACTOR, subjectId, detail }
        await recordAuditEvent({ ...db, now: () => instant }, { ...event, tenantId } as never)
        await db.withTenant(tenantId, (trx) => recordAuditEventsIn(db, trx, [bare, event] as never))
        const rows = await login
            .selectFrom('audit_events')
            .select(['tenant_id', 'org_id', 'actor_user_id', 'action', 'subject_type', 'subject_id', 'at'])
            .select(['credential_kind', 'credential_id', 'detail'])
            .where('action', '=', 'docket.filed')
            .orderBy('at', 'desc')
            .execute()
        const row = {
            ...{ tenant_id: tenantId, org_id: orgId, actor_user_id: 'user_ana', action: 'docket.filed' },
            ...{ subject_type: 'Docket', subject_id: subjectId, detail },
            ...{ credential_kind: 'api-token', credential_id: 't-1', at: expect.any(Date) },
        }
        const nulls = { subject_id: null, credential_kind: null, credential_id: null, detail: null }
        expect(rows).toHaveLength(3)
        expect(rows[0]).toEqual({ ...row, at: instant })
        expect(rows).toContainEqual({ ...row, ...nulls })

        const note = { docketId: HOSTILE, label: '[]', orgName: '' }
        const { id } = await insertNotification(db, {
            ...{ tenantId, orgId, recipientUserId: 'user_ana', kind: 'docket.flagged', payload: note },
        })
        const notices = await login
            .selectFrom('notifications')
            .select(['tenant_id', 'org_id', 'recipient_user_id', 'kind', 'payload', 'read_at'])
            .where('id', '=', id)
            .execute()
        const told = { tenant_id: tenantId, org_id: orgId, recipient_user_id: 'user_ana', read_at: null }
        expect(notices).toEqual([{ ...told, kind: 'docket.flagged', payload: note }])

        const { id: endpointId } = await createEndpoint(db, {
            ...{ tenantId, orgId, url: 'https://depot.example.test/in', eventKinds: ['docket.filed'] },
            ...{ secret: 'whsec_values', createdBy: 'user_ana' },
        })
        const payload = { docketId: '1', label: HOSTILE, orgId }
        expect(await enqueueWebhookEvent(db, { tenantId, orgId, kind: 'docket.filed', payload }, instant)).toBe(1)
        const deliveries = await login
            .selectFrom('webhook_deliveries')
            .select(['tenant_id', 'event_kind', 'payload', 'next_attempt_at'])
            .where('endpoint_id', '=', endpointId)
            .execute()
        expect(deliveries).toEqual([
            { tenant_id: tenantId, event_kind: 'docket.filed', payload, next_attempt_at: instant },
        ])
        await login.deleteFrom('webhook_endpoints').where('id', '=', endpointId).execute()

        const job = await submitJob(db, runner, { tenantId, orgId: null, kind: 'flaky-dockets', payload: {} })
        await recordJobStatus(db, tenantId, job.id, 'running')
        const failed = { error: HOSTILE, resultKey: '', message: 'm', now: instant }
        const { retry } = await recordJobStatus(db, tenantId, job.id, 'failed', failed)
        const attempts = await login
            .selectFrom('jobs')
            .select(['org_id', 'requested_by', 'runner_ref', 'status', 'result_key', 'error'])
            .select(['attempt', 'retry_of', 'run_after'])
            .where((eb) => eb.or([eb('id', '=', job.id), eb('retry_of', '=', job.id)]))
            .orderBy('attempt')
            .execute()
        const none = { org_id: null, requested_by: null, runner_ref: null }
        const first = { ...none, status: 'failed', result_key: '', error: HOSTILE }
        const second = { ...none, status: 'queued', result_key: null, error: null }
        expect(attempts).toEqual([
            { ...first, attempt: 1, retry_of: null, run_after: null },
            { ...second, attempt: 2, retry_of: job.id, run_after: retry!.runAfter },
        ])
    })
})

describe('the casts of the kit’s writes', () => {
    /** The statement as Kysely compiled it: the driver writes `(CAST(:kp1 AS uuid))` where that had `$1`. */
    const compiled = (statement: string) => statement.replace(/\(CAST\(:kp(\d+) AS [a-z ]+(?:\[\])?\)\)/g, '$$$1')
    /** A cast in a select's own list, `cast($1 as uuid) as "org_id"`: there Postgres has no column to infer from. */
    const LISTED = /(?:cast\((\$\d+) as (\w+)\)|(\$\d+)::(\w+)) as "(\w+)"/g
    /** Every other cast. */
    const CAST = /(?:cast\((\$\d+) as \w+\)|(\$\d+)::\w+\b)(?! as ")/g

    /** What is wrong with a statement's casts, by Postgres's own word: a value with none, or one of another type. */
    async function castProblems(statement: string, count: number): Promise<string[]> {
        const stated = statedTypes(statement, count)
        if (stated === null) return [`a value is not cast: ${statement}`]
        const { login } = worlds.pg
        const { rows } = await sql<{ types: string[] }>`
            SELECT public.sssb_describe(${statement.replace(CAST, '$1$2')}) AS types
        `.execute(login)
        const { types } = rows[0]!
        const problems = stated.flatMap((type, i) =>
            type === types[i] ? [] : [`$${i + 1} is cast to ${type}, and is ${types[i]}: ${statement}`],
        )
        const table = /^insert into "(\w+)"/.exec(statement)?.[1]
        for (const [, cast, castType, plain, plainType, column] of statement.matchAll(LISTED)) {
            const found = await sql<{ same: boolean }>`
                SELECT atttypid = to_regtype(${castType ?? plainType}) AS same FROM pg_catalog.pg_attribute
                WHERE attrelid = to_regclass(${table}) AND attname = ${column}
            `.execute(login)
            if (!found.rows[0]?.same) problems.push(`${cast ?? plain} is not the type of ${column}: ${statement}`)
        }
        return problems
    }

    const hash = () => createHash('sha256').update(randomUUID()).digest('hex')
    const soon = () => new Date(Date.now() + 120_000)
    /** The port with a world clock, whose instant a write then binds where it would have asked the database's. */
    const clocked = (db: DbPort): DbPort => ({ ...db, now: () => new Date() })
    /** Each write, after what it needs, which is not judged. */
    const WRITES: Record<string, (world: World) => Promise<() => Promise<unknown>>> = {
        'an audit row': async ({ db, tenantId, orgId }) => {
            const event = { orgId, ...ACTOR, action: 'docket.filed', subjectType: 'Docket', detail: { n: 1 } } as never
            return () => db.withTenant(tenantId, (trx) => recordAuditEventIn(db, trx, event))
        },
        'audit rows at the world clock': async ({ db, tenantId, orgId }) => {
            const event = { orgId, ...ACTOR, action: 'docket.filed', subjectType: 'Docket' } as never
            return () => db.withTenant(tenantId, (trx) => recordAuditEventsIn(clocked(db), trx, [event, event]))
        },
        'a job, its moves and its retry':
            async ({ db, tenantId, orgId }) =>
            async () => {
                const job = { tenantId, orgId, kind: 'flaky-dockets', payload: { a: 1 }, requestedBy: 'user_ana' }
                const { id } = await submitJob(db, { ...runner, startingRef: 'starting' }, job)
                await submitJob(db, runner, { ...job, payload: [] })
                await recordJobStatus(db, tenantId, id, 'running')
                const { retry } = await recordJobStatus(db, tenantId, id, 'failed', { error: 'e', resultKey: 'k' })
                expect(retry).not.toBeNull()
            },
        'webhook events': async ({ db, tenantId, orgId }) => {
            await createEndpoint(db, {
                ...{ tenantId, orgId, url: 'https://depot.example.test/in', eventKinds: ['docket.filed'] },
                ...{ secret: 'whsec_casts', createdBy: 'user_ana' },
            })
            const event = { orgId, kind: 'docket.filed', payload: { docketId: '1', label: 'l', orgId } } as const
            const events = [event, event, { ...event, orgId: randomUUID() }]
            return async () => {
                expect(await db.withTenant(tenantId, (trx) => enqueueWebhookEventsIn(db, trx, events))).toBe(2)
            }
        },
        'a notice': async ({ db, tenantId, orgId }) => {
            const payload = { docketId: '1', label: 'l', orgName: 'Depot' }
            const notice = { tenantId, orgId, recipientUserId: 'user_ana', kind: 'docket.flagged', payload } as const
            return () => insertNotification(db, notice)
        },
        'a personal token’s check, found and not': async ({ db, tenantId, orgId }) => {
            const token = { tenantId, orgId, userId: 'user_ana', label: 'l', hash: hash(), expiresAt: null }
            const minted = await insertPersonalToken(db, { ...token, secondFactor: false, audit: ACTOR })
            expect(minted).toBeTypeOf('object')
            return async () => {
                expect(await findAndTouchLivePersonalToken(db, tenantId, token.hash)).not.toBeNull()
                expect(await findDeadPersonalToken(db, tenantId, token.hash)).toBeNull()
            }
        },
        'a refused token, for a reason that is capped and one that is not': async ({ db, tenantId, orgId }) => {
            const refused = (reason: 'revoked' | 'standing', on = db) =>
                recordFailedSignIn(on, { tenantId, orgId, userId: 'user_ana', credentialId: hash(), reason }, soon())
            return async () => {
                expect([await refused('revoked'), await refused('standing')]).toEqual(['written', 'written'])
                expect(await refused('revoked', clocked(db))).toBe('written')
            }
        },
        'a first sighting':
            async ({ db, tenantId, orgId }) =>
            async () => {
                const who = { tenantId, orgId, userId: `user_${randomUUID()}` }
                for (const on of [db, clocked(db)]) {
                    const session = hash().slice(0, 16)
                    expect(await recordSessionSignIn(on, { ...who, session }, soon())).toBe('written')
                }
                const sighting = { ...who, providerOrgId: null, name: null, email: null }
                expect(await recordSighting(db, sighting, soon())).toBe(true)
            },
    }

    test.each(Object.keys(WRITES))('%s: every value is cast, to the type Postgres gives it', async (name) => {
        const write = await WRITES[name]!(worlds['the Data API'])
        sent.length = 0
        await write()
        const judged = sent.filter(({ parameters }) => parameters > 0)
        expect(judged.length).toBeGreaterThan(0)
        const problems = await Promise.all(judged.map((each) => castProblems(compiled(each.sql), each.parameters)))
        expect(problems.flat()).toEqual([])
    })

    test('the control: a missing cast, and one of another type, are named', async () => {
        const problems = async (statement: string, count: number) => (await castProblems(statement, count)).join()
        const update = (type: string) => `update "jobs" set "run_after" = cast($1 as ${type}) where "id" = $2::uuid`
        expect(await problems(update('timestamptz'), 2)).toBe('')
        expect(await problems(update('date'), 2)).toContain('$1 is cast to date, and is timestamp with time zone')
        expect(await problems('update "jobs" set "attempt" = cast($1 as bigint)', 1)).toContain('and is integer')
        expect(await problems('update "jobs" set "error" = $1', 1)).toContain('a value is not cast')
        const select = (type: string) => `insert into "audit_events" ("at") select cast($1 as ${type}) as "at"`
        expect(await problems(select('timestamptz'), 1)).toBe('')
        expect(await problems(select('date'), 1)).toContain('$1 is not the type of at')
    })
})
