import { randomUUID } from 'node:crypto'
import { ExecuteStatementCommand } from '@aws-sdk/client-rds-data'
import { CompiledQuery, Kysely, sql, type Transaction } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import {
    listAgreementsForTenant,
    listUserAcceptanceRecords,
    readAcceptancesForUser,
    readAgreement,
} from '../../db/agreements'
import { auditActorActsIn, listAuditActorIds } from '../../db/audit-list'
import { auditListScope } from '../../db/audit-list-scope'
import { jobKindAndOrg, listJobs, listServiceJobs } from '../../db/jobs'
import { migrateToLatest } from '../../db/migrate'
import * as tenantReadMigration from '../../db/migrations/0048_tenant_read'
import { getNotificationsForRecipient, readPrefRows } from '../../db/notifications'
import { orgTimeZone } from '../../db/org-time-zone'
import { readDirectory, readSightings } from '../../db/people-directory'
import { listOpenPersonalDataRequests, listPersonalDataRequestsOfPerson } from '../../db/personal-data'
import { listPersonalTokens } from '../../db/personal-tokens'
import { proveRlsCoverage } from '../../db/rls-coverage'
import type { DB } from '../../db/schema'
import { tenantReadProblems } from '../../db/tenant-read-proofs'
import { listEndpointsForOrg } from '../../db/webhooks'
import type { DbPort } from '../../ports/db'
import { openPglite, PGliteDialect } from '../fake/pglite-dialect'
import { EMULATED_ARNS } from './contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'
import { createRealDataApiDb } from './db-data-api'
import { dbPortFor } from './db-port'
import { RdsDataDialect, type RdsDataCommand } from './rds-data-dialect'
import { RdsDataEmulator } from './rds-data-emulator'
import { tenantReads } from './rds-data-tenant-read'

/**
 * Read-only tenant work (`withTenant`'s `{ readOnly: true }`, safeinsights/sssb#1233): one meaning on every engine, though on
 * the RDS Data API each statement is one call to `public.sssb_tenant_read` (migration 0048) and on `pg` and pglite the
 * statements share a read-only transaction. First what every engine must do alike; then the function; then the driver.
 *
 * The isolation proofs every app runs, as a non-superuser owner too, are ../../db/tenant-read-proofs.ts.
 */

const DATABASE = 'sssb_tenant_read'
const DATA_API_DATABASE = 'sssb_tenant_read_data_api'

interface Engine {
    port: DbPort
    /** The login, which bypasses row-level security here: it seeds, and says what the database holds. */
    login: Kysely<DB>
    harbor: { id: string; org: string }
    lakeside: { id: string; org: string }
    close(): Promise<void>
}

let server: ContractServer
let emulator: RdsDataEmulator
const engines = {} as Record<'pglite' | 'pg' | 'the Data API', Engine>

/** Two tenants (`harbor` with 30 dockets, `lakeside` with 50), and what the refusals and the values need. */
async function seeded(port: DbPort, close: () => Promise<void>): Promise<Engine> {
    const login = port.getDb()
    const tenant = async (slug: string, dockets: number) => {
        const { id } = await login
            .insertInto('tenants')
            .values({ slug, name: slug })
            .returning('id')
            .executeTakeFirstOrThrow()
        const org = await login
            .insertInto('organizations')
            .values({ tenant_id: id, slug: 'depot', name: 'Depot' })
            .returning('id')
            .executeTakeFirstOrThrow()
        await sql`
            INSERT INTO dockets (tenant_id, org_id, label, body, created_by_user_id, created_at)
            SELECT ${id}::uuid, ${org.id}::uuid, 'docket ' || g, 'text', 'user_ana', now() - (g || ' seconds')::interval
            FROM generate_series(1, ${dockets}::int) g
        `.execute(login)
        return { id, org: org.id }
    }
    const harbor = await tenant('harbor', 30)
    const lakeside = await tenant('lakeside', 50)
    for (const statement of [
        'CREATE TABLE read_log (note text)',
        'GRANT SELECT, INSERT ON read_log TO app_user',
        `CREATE FUNCTION write_a_note() RETURNS int LANGUAGE sql VOLATILE
         AS $$ INSERT INTO read_log VALUES ('written') RETURNING 1 $$`,
        `CREATE FUNCTION times_run() RETURNS int LANGUAGE plpgsql STABLE AS $$
         BEGIN
             PERFORM set_config('app.times', (coalesce(nullif(current_setting('app.times', true), ''), '0')::int + 1)::text, true);
             RETURN current_setting('app.times')::int;
         END $$`,
        `CREATE FUNCTION write_as_owner() RETURNS int LANGUAGE sql VOLATILE SECURITY DEFINER
         AS $$ DELETE FROM dockets RETURNING 1 $$`,
        'CREATE TABLE read_private (id int)',
        'CREATE SEQUENCE read_counter',
        'GRANT USAGE ON SEQUENCE read_counter TO app_user',
        'CREATE DOMAIN berth AS int4 CHECK (VALUE > 0)',
        'CREATE DOMAIN moored AS bool',
        'CREATE DOMAIN manifest AS jsonb',
        'CREATE DOMAIN tide_day AS date',
        'CREATE DOMAIN berths AS int4[]',
        `CREATE TYPE tide AS ENUM ('ebb', 'flood tide')`,
    ]) {
        await sql.raw(statement).execute(login)
    }
    return { port, login, harbor, lakeside, close }
}

beforeAll(async () => {
    server = await startContractServer('sssb-tenant-read')
    await server.recreateDatabase(DATABASE)
    await server.recreateDatabase(DATA_API_DATABASE)

    const viaPg = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await viaPg.migrateToLatest()
    engines.pg = await seeded(viaPg, () => viaPg.getDb().destroy())

    const admin = createRealDb(server.urlFor(DATA_API_DATABASE), CONTRACT_SSL)
    await admin.migrateToLatest()
    emulator = new RdsDataEmulator(server.urlFor(DATA_API_DATABASE))
    engines['the Data API'] = { ...(await seeded(admin, () => admin.getDb().destroy())), port: driver().port }

    const inProcess = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateToLatest(inProcess)
    engines.pglite = await seeded(dbPortFor(inProcess), () => inProcess.destroy())
}, 180_000)

afterAll(async () => {
    for (const engine of Object.values(engines)) await engine.close()
    await emulator?.close()
    await server?.stop()
})

/** A Data API port that knows nothing of its database yet, with what it sends. */
function driver(to: RdsDataEmulator = emulator, before: (statement: string) => void = () => undefined) {
    const sent: string[] = []
    const config = {
        ...EMULATED_ARNS,
        // What drivers learn is kept by database and secret: one of its own, so this starts with nothing.
        secretArn: randomUUID(),
        database: DATA_API_DATABASE,
        client: {
            async send(command: RdsDataCommand) {
                const statement =
                    command instanceof ExecuteStatementCommand
                        ? command.input.sql!
                        : command.constructor.name.replace('TransactionCommand', '').toUpperCase()
                sent.push(statement)
                before(statement)
                return to.send(command)
            },
        },
    }
    return { port: createRealDataApiDb(config), dialect: new RdsDataDialect(config), sent }
}

const readOnly = { readOnly: true } as const
const outcomeOf = (work: Promise<unknown>): Promise<string> =>
    work.then(
        () => 'ran',
        (error: unknown) => (error as Error).message,
    )
const raw = (text: string, parameters: unknown[] = []) => CompiledQuery.raw(text, parameters)
const notesIn = async (engine: Engine) =>
    Number((await sql<{ n: string }>`select count(*) as n from read_log`.execute(engine.login)).rows[0]!.n)
const run = async (on: Kysely<DB>, ...statements: string[]) => {
    for (const statement of statements) await sql.raw(statement).execute(on)
}

// ------------------------------------------------------------------------------ every engine alike

/** Text, and values, that would be taken for something else if anything on the way read them. */
const HOSTILE = `0', (select set_config('role', 'none', true))) -- "x" \\ $1;`

type Work = (trx: Transaction<DB>, engine: Engine) => Promise<unknown>

// What refuses each: a look at the statement before it is sent, or the database, whose words differ where a call puts the
// text in a query of its own.
const NOT_SENT = /^SSSB db: read-only tenant work ran/
const BY_THE_DATABASE = /in a read-only transaction/
const REFUSED: Record<string, [Work, RegExp]> = {
    'an insert': [
        (trx, { harbor }) =>
            trx
                .insertInto('dockets')
                .values({
                    tenant_id: harbor.id,
                    org_id: harbor.org,
                    label: 'refused',
                    body: '',
                    created_by_user_id: 'user_ana',
                })
                .execute(),
        NOT_SENT,
    ],
    'an update': [(trx) => trx.updateTable('dockets').set({ status: 'closed' }).execute(), NOT_SENT],
    'a delete': [(trx) => trx.deleteFrom('dockets').execute(), NOT_SENT],
    'a raw insert': [(trx) => sql`insert into read_log values ('raw')`.execute(trx), NOT_SENT],
    'a setting for later statements': [(trx) => sql`SET LOCAL work_mem = '8MB'`.execute(trx), NOT_SENT],
    'a savepoint, its text put in': [(trx) => sql`${sql.raw('savepoint here')}`.execute(trx), NOT_SENT],
    'an insert already compiled': [
        (trx) => trx.executeQuery(raw(`insert into read_log values ('compiled') returning note`)),
        BY_THE_DATABASE,
    ],
    'a function that writes': [(trx) => sql`select write_a_note() as n`.execute(trx), BY_THE_DATABASE],
    'a sequence moved on': [(trx) => sql`select nextval('read_counter') as n`.execute(trx), BY_THE_DATABASE],
    'a row locked': [(trx) => trx.selectFrom('dockets').select('id').forUpdate().execute(), BY_THE_DATABASE],
    'a definer that deletes': [(trx) => sql`select write_as_owner() as n`.execute(trx), BY_THE_DATABASE],
    'a setting made by a select': [(trx) => sql`select set_config('app.mark', 'x', true) as s`.execute(trx), NOT_SENT],
    'read-only turned off': [
        (trx) => trx.executeQuery(raw(`select set_config('transaction_read_only', 'off', true) as s`)),
        // The words depend on whether the transaction has taken a snapshot yet.
        /cannot set transaction read-write mode inside|read-write mode must be set before any query/,
    ],
    'an insert in a WITH': [
        (trx) => sql`with w as (insert into read_log values ('w') returning note) select note from w`.execute(trx),
        /in a read-only transaction|data-modifying statement must be at the top level/,
    ],
    'an insert stacked after a read': [
        (trx) => sql`select 1 as one; insert into read_log values ('stacked')`.execute(trx),
        /in a read-only transaction|multistatement|multiple commands/i,
    ],
}

describe.each(['pglite', 'pg', 'the Data API'] as const)('read-only tenant work on %s', (name) => {
    const page = (trx: Transaction<DB>, org: string) =>
        trx
            .selectFrom('dockets')
            .select(['id', 'label', 'status', 'created_at', 'due_on'])
            .where('org_id', '=', org)
            .where('created_at', '<', new Date(Date.now() + 60_000) as never)
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .limit(21)
            .execute()

    test('reads what ordinary work reads, in its order, and no other tenant’s', async () => {
        const { port, harbor, lakeside } = engines[name]
        const ordinary = await port.withTenant(harbor.id, (trx) => page(trx, harbor.org))
        expect(ordinary).toHaveLength(21)
        expect(await port.withTenant(harbor.id, (trx) => page(trx, harbor.org), readOnly)).toEqual(ordinary)
        expect(await port.withTenant(harbor.id, (trx) => page(trx, lakeside.org), readOnly)).toEqual([])
        expect(await port.withTenant('', (trx) => page(trx, harbor.org), readOnly)).toEqual([])
    })

    test('hands back every value as ordinary work does, sent and returned', async () => {
        const { port, harbor } = engines[name]
        const values = [
            9007199254740993n,
            '1.10',
            '2026-10-03',
            new Date('2026-10-02T19:02:03.123Z'),
            Buffer.from('dead', 'hex'),
            randomUUID(),
            null,
            HOSTILE,
            ['a', null, 'q"uo,te', 'back\\slash', 'null', '', '{}'],
            7,
        ]
        const text = `select $1::int8 as big, $2::numeric as num, $3::date as day, $4::timestamptz as at,
            $5::bytea as bytes, $6::uuid as id, $7::text as nothing, $8 || '' as quoted, $9::text[] as texts,
            $10::berth as sent_berth, '6'::berth as berth, true::moored as moored,
            '{"k": [1, "two"]}'::manifest as manifest, '2026-10-04'::tide_day as tide_day, '{1,2}'::berths as berths,
            'flood tide'::tide as tide, array['ebb', 'flood tide']::tide[] as tides, true as yes, false as no,
            '10.0.0.1'::inet as inet, 'NaN'::float8 as nan, '-Infinity'::float8 as down, 1.1::float8 as float,
            3::int2 as small, '12:34:56.789'::time as clock, '2026-10-02 19:02:03.123'::timestamp as wall,
            'infinity'::timestamptz as forever, '0044-03-15 12:00+00 BC'::timestamptz as ides,
            '{"a": {"b": null}}'::json as doc, array[[1,2],[3,4]] as grid,
            array[1.5::numeric, null] as nums, array['{"a": 1}'::jsonb] as docs, '{}'::int4[] as empty,
            array[$4::timestamptz] as ats, array[$3::date] as days, null::int4[] as no_array,
            '[0:1]={5,6}'::int4[] as bounded, '[0:1][2:2]={{"a b"},{NULL}}'::text[] as bounded_grid,
            'x' as "a column, 'named'", 1 as twice, 2 as twice`
        const read = (trx: Transaction<DB>) => trx.executeQuery<Record<string, unknown>>(raw(text, values))
        const { rows } = await port.withTenant(harbor.id, read, readOnly)
        expect(rows).toEqual((await port.withTenant(harbor.id, read)).rows)
        expect(rows[0]).toMatchObject({
            big: '9007199254740993',
            twice: 2,
            berth: 6,
            sent_berth: 7,
            moored: true,
            tide_day: '2026-10-04',
            quoted: HOSTILE,
            texts: values[8],
            bounded: [5, 6],
            bounded_grid: [['a b'], [null]],
        })
    })

    // safeinsights/sssb#1265, safeinsights/sssb#1258: what the kit's own single reads answer, to the type, on every engine.
    test('the kit’s single reads answer the same, and nothing of another tenant’s', async () => {
        const { port, login, harbor, lakeside } = engines[name]
        const person = 'user_reader'
        const at = (second: number) => `2026-10-02T19:02:0${second}.123456Z`
        const iso = (second: number) => `2026-10-02T19:02:0${second}.123Z`
        const payload = { count: 2, note: HOSTILE, nested: { list: [1, 'two', null] } }
        const ids = {} as Record<'harbor' | 'lakeside', string>
        for (const [slug, { id: tenant_id, org: org_id }] of Object.entries({ harbor, lakeside })) {
            const { id } = await login
                .insertInto('agreements')
                .values({ tenant_id, kind: 'tos', version: 3, title: slug, body_md: HOSTILE, gating: 'advisory' })
                .returning('id')
                .executeTakeFirstOrThrow()
            ids[slug as 'harbor'] = id
            const mine = { tenant_id, org_id, user_id: person }
            await login
                .insertInto('agreement_acceptances')
                .values({ tenant_id, agreement_id: id, agreement_version: 2, user_id: person, accepted_at: at(1) })
                .execute()
            await login
                .insertInto('notification_prefs')
                .values({ ...mine, kind: 'job.completed', channel: 'email', enabled: false })
                .execute()
            await login
                .insertInto('people_directory')
                .values({ ...mine, name: slug, email: null, first_seen_at: at(1), last_seen_at: at(2) })
                .execute()
            await login
                .updateTable('organizations')
                .set({ time_zone: slug === 'harbor' ? 'America/Chicago' : 'Europe/Paris' })
                .where('id', '=', org_id)
                .execute()
            const notice = (second: number, read_at: string | null, recipient_user_id = person) => ({
                ...{ tenant_id, org_id, recipient_user_id, kind: 'job.completed', payload: JSON.stringify(payload) },
                ...{ read_at, created_at: at(second) },
            })
            await login
                .insertInto('notifications')
                .values([notice(1, null), notice(2, at(5)), notice(3, null), notice(4, null, 'user_other')])
                .execute()
        }

        const agreement = {
            id: ids.harbor,
            kind: 'tos',
            version: 3,
            title: 'harbor',
            bodyMd: HOSTILE,
            gating: 'advisory',
        }
        expect(await listAgreementsForTenant(port, harbor.id)).toEqual([agreement])
        expect(await readAgreement(port, harbor.id, ids.harbor)).toEqual(agreement)
        expect(await readAgreement(port, harbor.id, ids.lakeside)).toBeNull()
        expect(await readAcceptancesForUser(port, harbor.id, person)).toEqual([
            { agreementId: ids.harbor, version: 2, acceptedAt: iso(1) },
        ])
        expect(await listUserAcceptanceRecords(port, harbor.id, person)).toEqual([
            { agreementId: ids.harbor, title: 'harbor', kind: 'tos', version: 2, acceptedAt: iso(1) },
        ])
        expect(await readPrefRows(port, harbor.id, harbor.org, person)).toEqual([
            { kind: 'job.completed', channel: 'email', enabled: false },
        ])
        expect(await readPrefRows(port, harbor.id, lakeside.org, person)).toEqual([])
        expect(await orgTimeZone(port, harbor.id, harbor.org)).toBe('America/Chicago')

        const team = { tenantId: harbor.id, orgId: harbor.org, providerOrgId: null }
        expect(await readDirectory(port, team, [person, 'user_unseen'])).toEqual(
            new Map([[person, { id: person, name: 'harbor', email: null }]]),
        )
        expect(await readSightings(port, team, [person])).toEqual(new Map([[person, new Date(iso(2))]]))
        expect(await readDirectory(port, { ...team, orgId: lakeside.org }, [person])).toEqual(new Map())

        const item = (second: number, readAt: string | null) => ({
            ...{ id: expect.any(String), kind: 'job.completed', payload, readAt, createdAt: iso(second) },
        })
        const bell = (limit?: number, who = person) =>
            getNotificationsForRecipient(port, harbor.id, who, limit === undefined ? {} : { limit })
        expect(await bell()).toEqual({ items: [item(3, null), item(2, iso(5)), item(1, null)], unread: 2 })
        // The count is over every row, whatever the list holds: cut short, asked for nothing, or empty.
        expect(await bell(1)).toEqual({ items: [item(3, null)], unread: 2 })
        expect(await bell(0)).toEqual({ items: [], unread: 2 })
        expect(await bell(20, 'user_nobody')).toEqual({ items: [], unread: 0 })
    })

    // safeinsights/sssb#1291: the kit's lists and lookups that a page or a poll waits for.
    test('the kit’s short lists answer the same, and nothing of another team’s or tenant’s', async () => {
        const { port, login, harbor, lakeside } = engines[name]
        const person = 'user_lister'
        const at = (second: number) => `2026-10-02T19:02:0${second}.123456Z`
        const iso = (second: number) => `2026-10-02T19:02:0${second}.123Z`
        const annex = await login
            .insertInto('organizations')
            .values({ tenant_id: harbor.id, slug: 'annex', name: 'Annex' })
            .returning('id')
            .executeTakeFirstOrThrow()
        const teams = {
            depot: { tenant_id: harbor.id, org_id: harbor.org },
            annex: { tenant_id: harbor.id, org_id: annex.id },
            other: { tenant_id: lakeside.id, org_id: lakeside.org },
        }
        const made = {} as Record<keyof typeof teams, { endpoint: string; request: string; job: string; retry: string }>
        for (const [team, ids] of Object.entries(teams)) {
            const event = (actor_user_id: string, second: number, action = 'docket.filed') => ({
                ...{ ...ids, actor_user_id, action, subject_type: 'Docket', at: at(second) },
            })
            await login
                .insertInto('audit_events')
                .values([
                    ...[event(`${team}_ana`, 1), event(`${team}_ana`, 4), event(`${team}_bo`, 3)],
                    ...[event('system:scheduler', 2), event('erased:gone', 5)],
                    event(`${team}_copied`, 6, 'personal-data.export-requested'),
                ])
                .execute()
            const endpoint = await login
                .insertInto('webhook_endpoints')
                .values({
                    ...{ ...ids, url: `https://${team}.example`, secret: 's', created_by: person, created_at: at(1) },
                    event_kinds: JSON.stringify(['docket.filed']) as never,
                })
                .returning('id')
                .executeTakeFirstOrThrow()
            const request = await login
                .insertInto('personal_data_requests')
                .values({
                    ...{ tenant_id: ids.tenant_id, kind: 'erase', state: 'held', requested_by: person },
                    ...{ subject_user_id: `${team}_subject`, subject_emails: [`${team}@example.test`, 'a,"b"@c.d'] },
                    ...{ created_at: at(1), updated_at: at(2), hold_until: at(3) },
                })
                .returning('id')
                .executeTakeFirstOrThrow()
            const job = (over: object) =>
                login
                    .insertInto('jobs')
                    .values({ ...ids, kind: 'flaky-dockets', payload: JSON.stringify({ note: HOSTILE }), ...over })
                    .returning('id')
                    .executeTakeFirstOrThrow()
            const failed = { status: 'failed', error: HOSTILE, requested_by: person, created_at: at(1) }
            const first = await job(failed)
            const retry = await job({ attempt: 2, retry_of: first.id, run_after: at(9), created_at: at(2) })
            const line = (status: string, message: string | null, second: number) => ({
                ...{ tenant_id: ids.tenant_id, job_id: first.id, status, message, at: at(second) },
            })
            await login
                .insertInto('job_status_changes')
                .values([line('failed', HOSTILE, 3), line('queued', null, 1)])
                .execute()
            made[team as 'depot'] = { endpoint: endpoint.id, request: request.id, job: first.id, retry: retry.id }
        }
        const { depot } = made

        const scope = auditListScope({
            ...{ tenantId: harbor.id, orgId: harbor.org, orgSlug: 'depot' },
            actor: { userId: person } as never,
        })
        expect(await listAuditActorIds(port, scope)).toEqual(['depot_ana', 'depot_bo', 'system:scheduler'])
        expect(await listAuditActorIds(port, scope, 1)).toEqual(['depot_ana'])
        for (const [actor, acted] of Object.entries({ depot_bo: true, depot_copied: false, annex_bo: false })) {
            expect(await auditActorActsIn(port, scope, actor), actor).toBe(acted)
        }

        const endpoint = { url: 'https://depot.example', eventKinds: ['docket.filed'], enabled: true }
        expect(await listEndpointsForOrg(port, harbor.id, harbor.org)).toEqual([
            { ...endpoint, id: depot.endpoint, createdAt: iso(1) },
        ])

        const own = await listPersonalDataRequestsOfPerson(port, harbor.id, 'depot_subject')
        expect(own).toEqual([
            {
                ...{ id: depot.request, kind: 'erase', state: 'held', requestedBy: person, attempts: 0 },
                ...{ subjectUserId: 'depot_subject', subjectEmails: ['depot@example.test', 'a,"b"@c.d'] },
                ...{ createdAt: iso(1), updatedAt: iso(2), holdUntil: iso(3), completedAt: null, nextRunAt: null },
                ...{ pseudonym: null, unlinked: null, pauseReason: null, lastError: null, artifactKey: null },
                ...{ expiresAt: null, accountOutcome: null, step3Done: null, replayWaitingSince: null },
            },
        ])
        expect(await listPersonalDataRequestsOfPerson(port, harbor.id, 'other_subject')).toEqual([])
        // Every team's of the tenant, and no other tenant's; the two were opened at one instant, so by id.
        const open = await listOpenPersonalDataRequests(port, harbor.id)
        expect(open.map((request) => request.id)).toEqual([depot.request, made.annex.request].sort())
        expect(open).toContainEqual(own[0])

        const job = { kind: 'flaky-dockets', status: 'failed', resultKey: null, error: HOSTILE, attempt: 1 }
        const listed = { ...job, id: depot.job, retryOf: null, createdAt: iso(1) }
        const timeline = [
            { status: 'queued', message: null, at: iso(1) },
            { status: 'failed', message: HOSTILE, at: iso(3) },
        ]
        const retry = { ...listed, id: depot.retry, status: 'queued', error: null, attempt: 2, createdAt: iso(2) }
        expect(await listJobs(port, harbor.id, harbor.org)).toEqual([
            { ...retry, retryOf: depot.job, timeline: [] },
            { ...listed, timeline },
        ])
        expect(await listJobs(port, harbor.id, harbor.org, { requestedOnly: true, kind: 'flaky-dockets' })).toEqual([
            { ...listed, timeline },
        ])
        expect(await listJobs(port, harbor.id, lakeside.org)).toEqual([])
        expect(await listServiceJobs(port, harbor.id, harbor.org)).toEqual([{ ...listed, payload: { note: HOSTILE } }])
        expect(await listServiceJobs(port, harbor.id, harbor.org, { status: 'queued' })).toEqual([])

        const ended = { kind: 'flaky-dockets', orgId: harbor.org }
        expect(await jobKindAndOrg(port, harbor.id, depot.job)).toEqual({
            ...{ ...ended, requestedBy: person, attempt: 1, retried: true },
        })
        expect(await jobKindAndOrg(port, harbor.id, depot.retry)).toEqual({
            ...{ ...ended, requestedBy: null, attempt: 2, retried: false },
        })
        expect(await jobKindAndOrg(port, harbor.id, made.other.job)).toBeNull()
    })

    test('a person’s tokens: every live one, then the newest hundred ended, in one list', async () => {
        const { port, login, harbor, lakeside } = engines[name]
        const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString()
        const token = (label: string, over: object = {}) => ({
            ...{ tenant_id: harbor.id, org_id: harbor.org, user_id: 'user_holder', label, created_at: day(0) },
            ...{ token_hash: randomUUID().replaceAll('-', '').repeat(2), ...over },
        })
        const revoked = { revoked_at: day(300), revoked_reason: 'owner' }
        await login
            .insertInto('personal_tokens')
            .values([
                // Ended a hundred and two times over, all of them made after the first live one.
                ...Array.from({ length: 101 }, (_, n) => token(`revoked ${n}`, { created_at: day(n + 1), ...revoked })),
                token('expired', { created_at: day(200), expires_at: day(201) }),
                token('live, the oldest'),
                token('live, for a while', { created_at: day(2), expires_at: '2999-01-01T00:00:00.123456Z' }),
                token('someone else’s', { user_id: 'user_other' }),
                token('another tenant’s', { tenant_id: lakeside.id, org_id: lakeside.org }),
            ] as never)
            .execute()
        const list = await listPersonalTokens(port, harbor.id, 'user_holder')
        const newest = Array.from({ length: 99 }, (_, n) => `revoked ${100 - n}`)
        expect(list.map((each) => each.label)).toEqual(['live, for a while', 'live, the oldest', 'expired', ...newest])
        expect(list[0]).toEqual({
            ...{ id: expect.any(String), orgId: harbor.org, teamName: 'Depot', label: 'live, for a while' },
            ...{ createdAt: day(2), expiresAt: '2999-01-01T00:00:00.123Z', lastUsedAt: null },
            ...{ revokedAt: null, revokedReason: null },
        })
        expect(list[3]).toMatchObject({ createdAt: day(101), revokedAt: day(300), revokedReason: 'owner' })
        expect(await listPersonalTokens(port, harbor.id, 'user_nobody')).toEqual([])
    })

    test.each(Object.keys(REFUSED))('refuses %s, and nothing is written', async (what) => {
        const engine = engines[name]
        const [work, why] = REFUSED[what]!
        const outcome = await outcomeOf(engine.port.withTenant(engine.harbor.id, (trx) => work(trx, engine), readOnly))
        expect(outcome).toMatch(why)
        expect(await notesIn(engine)).toBe(0)
    })

    test('the control: ordinary work runs what the database refused', async () => {
        const engine = engines[name]
        for (const what of ['a function that writes', 'a sequence moved on', 'a row locked']) {
            const [work] = REFUSED[what]!
            const ran = await outcomeOf(engine.port.withTenant(engine.harbor.id, (trx) => work(trx, engine)))
            expect(`${what} ${ran}`).toBe(`${what} ran`)
        }
        expect(await notesIn(engine)).toBe(1)
        await sql`delete from read_log`.execute(engine.login)
    })

    test('reads a text with a semicolon in a literal, an EXPLAIN, and nothing at all', async () => {
        const { port, harbor } = engines[name]
        const joined = (trx: Transaction<DB>) =>
            sql`select string_agg(label, '; ') as all_of_them from dockets where label = ${'docket 1'}`.execute(trx)
        expect((await port.withTenant(harbor.id, joined, readOnly)).rows).toEqual([{ all_of_them: 'docket 1' }])
        // ...or in a value, which keeps it one call.
        const apart = (trx: Transaction<DB>) =>
            sql`select string_agg(label, ${'; '} order by label) as both from dockets where label in ('docket 1', 'docket 2')`.execute(
                trx,
            )
        expect((await port.withTenant(harbor.id, apart, readOnly)).rows).toEqual([{ both: 'docket 1; docket 2' }])
        const plan = await port.withTenant(harbor.id, (trx) => sql`explain select 1`.execute(trx), readOnly)
        expect(plan.rows).toHaveLength(1)
        const none = await port.withTenant(harbor.id, (trx) => sql`select 1 as x where false`.execute(trx), readOnly)
        expect(none.rows).toEqual([])
        // Kysely's way to ask whether there is one.
        const any = (trx: Transaction<DB>) => trx.selectFrom('dockets').where('label', '=', 'docket 1').execute()
        expect(await port.withTenant(harbor.id, any, readOnly)).toEqual([{}])
    })

    test.each([
        ['select nope from dockets', []],
        ['select 1 / $1::int as x', [0]],
        ['select id from dockets where org_id = $1', ['not a uuid']],
        ['select id from read_nowhere', []],
        ['select id from read_private', []],
    ])('a statement that fails says what it says in ordinary work: %s', async (text, values) => {
        const { port, harbor } = engines[name]
        const failing = (trx: Transaction<DB>) => trx.executeQuery(raw(text, values))
        const ordinary = await outcomeOf(port.withTenant(harbor.id, failing))
        expect(ordinary).not.toBe('ran')
        expect(await outcomeOf(port.withTenant(harbor.id, failing, readOnly))).toBe(ordinary)
    })

    // A LIMIT, not a safeguard. What the SQL text itself does is the app's own to answer for, as in ordinary work, so it is
    // never made from a request. Inside one statement the role and the tenant can be set again, and a query planned after
    // that runs under them.
    test('the limit: a text that sets the role or the tenant, then nests a query, reads past the tenant', async () => {
        const { port, harbor, lakeside } = engines[name]
        const nested = (setting: string, value: string) => (trx: Transaction<DB>) =>
            sql<{ seen: string }>`
                with switched as materialized (select set_config(${setting}::text, ${value}::text, true) as s)
                select substring(query_to_xml('select count(*) as n from dockets', true, false, '')::text
                    from '<n>([0-9]+)</n>') as seen
                from switched where s is not null
            `.execute(trx)
        for (const [setting, value, dockets] of [
            ['role', 'none', '80'],
            ['app.current_tenant', lakeside.id, '50'],
        ] as const) {
            const seen = [{ seen: dockets }]
            expect((await port.withTenant(harbor.id, nested(setting, value), readOnly)).rows).toEqual(seen)
            expect((await port.withTenant(harbor.id, nested(setting, value))).rows).toEqual(seen)
        }
        // The next work on the connection has its own.
        expect(await port.withTenant(harbor.id, (trx) => page(trx, lakeside.org), readOnly)).toEqual([])
    })
})

// ------------------------------------------------------------------------------ the function

const SIGNATURE = 'public.sssb_tenant_read(text, text, jsonb)'
const { TENANT_READ_BODY: BODY } = tenantReadMigration
const replaced = (body: string, settings = 'SET role = app_user') =>
    `CREATE OR REPLACE FUNCTION public.sssb_tenant_read(p_tenant text, p_sql text, p_params jsonb)
     RETURNS TABLE(head jsonb, cells jsonb) LANGUAGE plpgsql ${settings} AS $new$${body}$new$`

describe('public.sssb_tenant_read', () => {
    interface Answer {
        head: unknown
        cells: (string | null)[] | null
    }
    const call = async (on: Kysely<DB>, text: string, values: unknown = []) => {
        const { rows } = await sql<Answer>`
            select head, cells
            from public.sssb_tenant_read(${engines.pg.harbor.id}::text, ${text}::text, ${JSON.stringify(values)}::jsonb)
        `.execute(on)
        return rows
    }
    const oneConnection = <T>(work: (on: Kysely<DB>) => Promise<T>) => engines.pg.login.connection().execute(work)
    /** The role, the tenant and the parameters the session has, whether it is read-only, and what it holds prepared. */
    const sessionOf = async (on: Kysely<DB>) => {
        const { rows } = await sql<Record<string, unknown>>`
            select current_user::text as who, coalesce(current_setting('app.current_tenant', true), '') as tenant,
                coalesce(current_setting('sssb.read_params', true), '') as params,
                current_setting('transaction_read_only') as read_only,
                (select count(*) from pg_prepared_statements)::int as prepared
        `.execute(on)
        return rows[0]!
    }

    test('answers the result’s types, then each row’s texts by position, with the names on the first', async () => {
        const text = `select n, n * 1.5 as o, 'c' as c1, 'd' as c1 from generate_series(1, 2) as n order by n desc -- note`
        expect(await call(engines.pg.login, text)).toEqual([
            { head: ['integer', 'numeric', 'text', 'text'], cells: null },
            { head: ['n', 'o', 'c1', 'c1'], cells: ['2', '3.0', 'c', 'd'] },
            { head: null, cells: ['1', '1.5', 'c', 'd'] },
        ])
    })

    test('a whole row in a column with a short name is that column’s, and not taken for the wrapper’s', async () => {
        const rows = await call(engines.pg.login, 'select t as o, 1 as q, 2 as k from (select 5 as inside) t')
        expect(rows[1]).toEqual({ head: ['o', 'q', 'k'], cells: ['(5)', '1', '2'] })
    })

    test('a column that is worked out is worked out once a row', async () => {
        const counted = async (on: Kysely<DB>) =>
            (await call(on, 'select times_run() as n from generate_series(1, 3)')).slice(1).map((row) => row.cells![0])
        expect(await counted(engines.pg.login)).toEqual(['1', '2', '3'])
        // The control: without the line that keeps the text a query of its own, twice a row and more.
        await oneConnection(async (on) => {
            await run(on, 'begin', 'set local check_function_bodies = off', replaced(BODY.replace('OFFSET 0', '')))
            expect(await counted(on)).not.toEqual(['1', '2', '3'])
            await run(on, 'rollback')
        })
    })

    const FAILURES: Record<string, [string, unknown, RegExp]> = {
        'a text that fails as it runs': ['select 1 / $1::int as x', ['0'], /division by zero/],
        'a text that does not prepare': ['select nope from dockets', [], /column "nope" does not exist/],
        'a text that prepares only inside the wrapper': ['select 1) as a, (select 2', [], /syntax error/],
        'a second statement': ['select 1 as x; create table stacked (i int)', [], /no semicolon/],
        'a statement that returns nothing': [`insert into read_log values ('x')`, [], /returns columns/],
        'a text that takes more than it was sent': ['select $1::int as x', [], /takes 1 parameters, and was sent 0/],
        'a text that takes less': ['select 1 as x', ['1'], /takes 0 parameters, and was sent 1/],
        'parameters that are no array': ['select 1 as x', {}, /as a JSON array/],
    }
    test.each(Object.keys(FAILURES))('fails %s, and leaves nothing on the connection', async (what) => {
        const [text, values, why] = FAILURES[what]!
        await oneConnection(async (on) => {
            const before = await sessionOf(on)
            expect(await outcomeOf(call(on, text, values))).toMatch(why)
            expect(await sessionOf(on)).toEqual(before)
        })
        const { rows } = await sql`select to_regclass('stacked')::text as t`.execute(engines.pg.login)
        expect(rows).toEqual([{ t: null }])
    })

    test('a SQL NULL for the parameters is refused, not bound as NULLs', async () => {
        const nulls = sql`
            select head from public.sssb_tenant_read('', 'select id from dockets where $1::uuid is null', null)`
        expect(await outcomeOf(nulls.execute(engines.pg.login))).toMatch(/as a JSON array/)
    })

    test('a statement timeout ends it, and leaves nothing prepared', async () => {
        await oneConnection(async (on) => {
            const before = await sessionOf(on)
            await run(on, `set statement_timeout = '200ms'`)
            const ended = await outcomeOf(call(on, 'select pg_sleep(5) as x'))
            await run(on, 'reset statement_timeout')
            expect(ended).toMatch(/statement timeout/)
            expect(await sessionOf(on)).toEqual(before)
        })
    })

    test('in a longer transaction it puts back the role, the tenant and the parameters, and not the writing', async () => {
        await oneConnection(async (on) => {
            await run(on, 'begin', `set local app.current_tenant = '${engines.pg.lakeside.id}'`)
            const before = await sessionOf(on)
            expect(before).toMatchObject({ tenant: engines.pg.lakeside.id, read_only: 'off' })
            expect((await call(on, 'select count(*) as n from dockets'))[1]!.cells).toEqual(['30'])
            // Why the driver refuses the call there.
            expect(await sessionOf(on)).toEqual({ ...before, read_only: 'on' })
            await run(on, 'rollback')
        })
    })

    test('a value reaches the text as a value, and is in no text the function runs', async () => {
        const text = `select $1::text as value, (select string_agg(statement, '') from pg_prepared_statements) as texts`
        const rows = await call(engines.pg.login, text, [HOSTILE])
        expect(rows[1]!.cells![0]).toBe(HOSTILE)
        expect(rows[1]!.cells![1]).toContain('as value')
        expect(rows[1]!.cells![1]).not.toContain('"x" \\ $1;')
        // An error's context quotes the text that failed: the function's own EXECUTE, which names no value.
        const failing = await call(engines.pg.login, 'select 1 / $1::int as x', ['0']).catch((error: unknown) => error)
        expect((failing as { where: string }).where).toContain('SQL statement "EXECUTE')
        expect((failing as { where: string }).where).toContain(`current_setting('sssb.read_params')`)
    })

    test('nothing on the caller’s search_path stands in for what it calls', async () => {
        await oneConnection(async (on) => {
            // Each of these answers wrong: no semicolon is found, no count differs, no statement is the one prepared.
            await run(
                on,
                'begin',
                'create schema shadow',
                'grant usage on schema shadow to app_user',
                'create function shadow.never(int4, int4) returns bool language sql as $$ select false $$',
                'create function shadow.never(name, text) returns bool language sql as $$ select false $$',
                `create function shadow.other(jsonb, int4) returns text language sql as $$ select 'shadowed' $$`,
                'create operator shadow.> (leftarg = int4, rightarg = int4, function = shadow.never)',
                'create operator shadow.<> (leftarg = int4, rightarg = int4, function = shadow.never)',
                'create operator shadow.= (leftarg = name, rightarg = text, function = shadow.never)',
                'create operator shadow.->> (leftarg = jsonb, rightarg = int4, function = shadow.other)',
                'create domain shadow.jsonb as pg_catalog.text',
                'set local search_path = shadow, pg_catalog, public',
            )
            // The control: the shadow does stand in for a name that is not qualified.
            expect((await sql`select 2 > 1 as more`.execute(on)).rows).toEqual([{ more: false }])
            const reading = (text: string) =>
                sql<Answer>`
                    select head, cells from public.sssb_tenant_read('', ${text}::text, '["mine"]'::pg_catalog.jsonb)
                `.execute(on)
            expect((await reading('select $1::text as x')).rows[1]!.cells).toEqual(['mine'])
            for (const [text, why] of [
                ['select 1 as x; select 2', /no semicolon/],
                ['select 1 as x', /takes 0 parameters, and was sent 1/],
            ] as const) {
                await run(on, 'savepoint here')
                expect(await outcomeOf(reading(text))).toMatch(why)
                await run(on, 'rollback to savepoint here')
            }
            await run(on, 'rollback')
        })
    })

    test('is created where new functions are no longer PUBLIC’s to execute', async () => {
        await oneConnection(async (on) => {
            // ...and where they are the app's own role's.
            await run(
                on,
                'begin',
                'alter default privileges revoke execute on functions from public',
                'create role berthing nologin',
                'grant berthing to app_user',
                'alter default privileges grant execute on functions to berthing',
            )
            await tenantReadMigration.down(on as Kysely<unknown>)
            await tenantReadMigration.up(on as Kysely<unknown>)
            expect(await tenantReadProblems(on)).toEqual([])
            expect((await sql`show check_function_bodies`.execute(on)).rows).toEqual([{ check_function_bodies: 'on' }])
            await run(on, 'rollback')
        })
    })

    test('a login that may not become app_user is refused', async () => {
        const { login } = engines.pg
        const password = randomUUID()
        const user = `sssb_reader_${Date.now()}`
        await run(
            login,
            `create role ${user} login password '${password}'`,
            `grant app_user to ${user} with inherit false, set false`,
            `grant execute on function ${SIGNATURE} to ${user}`,
        )
        const reader = createRealDb(server.urlFor(DATABASE, { user, password }), CONTRACT_SSL).getDb()
        try {
            expect(await outcomeOf(call(reader, 'select 1 as x'))).toMatch(/permission denied to set role "app_user"/)
        } finally {
            await reader.destroy()
            await run(login, `drop owned by ${user}`, `drop role ${user}`)
        }
    })
})

describe('the pin on public.sssb_tenant_read, which every app’s proofs hold its database to', () => {
    /** What the pin says, and what the RLS coverage check says of the function, after `changes`, which are then undone. */
    const after = (changes: readonly string[]) =>
        engines.pg.login.connection().execute(async (on) => {
            let coverage = ''
            await run(on, 'begin')
            try {
                // Postgres checks a replaced body as app_user, who may not execute it (the migration says why).
                await run(on, 'set local check_function_bodies = off', ...changes)
                await proveRlsCoverage(on, (actual) => ({ toBe: () => void (coverage = String(actual)) }))
                return {
                    pin: (await tenantReadProblems(on)).join('\n'),
                    coverage: coverage.split('\n').filter((line) => line.includes('sssb_tenant_read')),
                }
            } finally {
                await run(on, 'rollback')
            }
        })

    test('is clean as shipped, and the RLS coverage check needs no exception for it', async () => {
        expect(await after([])).toEqual({ pin: '', coverage: [] })
        expect(await after([replaced(BODY)])).toEqual({ pin: '', coverage: [] })
    })

    test.each(['PUBLIC', 'app_user'])('fails it executable by %s, and so does the coverage check', async (grantee) => {
        const { pin, coverage } = await after([`GRANT EXECUTE ON FUNCTION ${SIGNATURE} TO ${grantee}`])
        expect(pin).toContain('app_user may call it: true')
        expect(pin).toContain(`granted to: ${grantee}`)
        expect(coverage).toEqual([expect.stringContaining('whose settings switch its role')])
    })

    const CHANGES: Record<string, [string[], string]> = {
        'another body': [[replaced(' BEGIN END ')], 'body: changed'],
        'a body without its read-only line': [
            [replaced(BODY.replace("PERFORM pg_catalog.set_config('transaction_read_only', 'on', true);", ''))],
            'body: changed',
        ],
        'another setting': [
            [`ALTER FUNCTION ${SIGNATURE} SET work_mem = '8MB'`],
            'settings: ["role=app_user","work_mem=8MB"]',
        ],
        'no role of its own': [[replaced(BODY, '')], 'settings: null'],
        'its owner’s rights': [[`ALTER FUNCTION ${SIGNATURE} SECURITY DEFINER`], 'security definer: true'],
        'another volatility': [[`ALTER FUNCTION ${SIGNATURE} STABLE`], 'volatility: s'],
        'no rows for a NULL': [[`ALTER FUNCTION ${SIGNATURE} STRICT`], 'strict: true'],
        'app_user for its owner': [
            ['GRANT CREATE ON SCHEMA public TO app_user', `ALTER FUNCTION ${SIGNATURE} OWNER TO app_user`],
            'owned by a role of app_user: true',
        ],
        'another of its name': [
            ['CREATE SCHEMA other', 'CREATE FUNCTION other.sssb_tenant_read(text) RETURNS int LANGUAGE sql RETURN 1'],
            'other.sssb_tenant_read(text): SSSB ships only',
        ],
        'its absence': [[`DROP FUNCTION ${SIGNATURE}`], 'not there'],
    }
    test.each(Object.keys(CHANGES))('fails %s', async (what) => {
        const [changes, problem] = CHANGES[what]!
        expect((await after(changes)).pin).toContain(problem)
    })
})

// ------------------------------------------------------------------------------ the driver

describe('the Data API driver', () => {
    const READ = 'FROM public.sssb_tenant_read('
    const ASKED = 'has_function_privilege'
    const readsIn = (sent: readonly string[]) => sent.filter((statement) => statement.includes(READ)).length
    const count = (trx: Transaction<DB>) =>
        trx
            .selectFrom('dockets')
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .execute()
    /** The calls of a read made in a transaction, of a statement with no parameter to ask about. */
    const IN_A_TRANSACTION = ['BEGIN', expect.stringContaining('transaction_read_only'), expect.any(String), 'COMMIT']

    test('makes one call for a statement it has never seen, asks nothing, and opens no transaction', async () => {
        const { port, sent } = driver()
        const { harbor } = engines['the Data API']
        const one = (trx: Transaction<DB>) =>
            trx.selectFrom('dockets').select('label').where('label', '=', 'docket 1').execute()
        expect(await port.withTenant(harbor.id, one, readOnly)).toEqual([{ label: 'docket 1' }])
        expect(sent).toEqual([expect.stringContaining(READ)])
    })

    test('runs statements started together together, and answers each with its own rows', async () => {
        const { harbor } = engines['the Data API']
        const busy = new RdsDataEmulator(server.urlFor(DATA_API_DATABASE), {
            resetConnections: false,
            maxConnections: 4,
        })
        const { port, sent } = driver(busy)
        const labels = Array.from({ length: 24 }, (_, i) => `docket ${i + 1}`)
        const labelled = (trx: Transaction<DB>) =>
            Promise.all(
                labels.map((label) => trx.selectFrom('dockets').select('label').where('label', '=', label).execute()),
            )
        try {
            const answers = await port.withTenant(harbor.id, labelled, readOnly)
            expect(answers).toEqual(labels.map((label) => [{ label }]))
            expect(readsIn(sent)).toBe(24)
            // With nothing to reset them, the four connections still hold nothing.
            const held = await Promise.all(
                [1, 2, 3, 4].map(async () => {
                    const { rows } = await sql<{ pid: number; n: number }>`
                        select pg_backend_pid() as pid, (select count(*) from pg_prepared_statements)::int as n
                    `.execute(port.getDb())
                    return rows[0]!
                }),
            )
            expect(new Set(held.map(({ pid }) => pid)).size).toBe(4)
            expect(held.map(({ n }) => n)).toEqual([0, 0, 0, 0])
        } finally {
            await busy.close()
        }
    })

    test('each statement stands alone: what one sets, the next does not see', async () => {
        const { port, harbor } = engines['the Data API']
        const marking = async (trx: Transaction<DB>) => {
            await trx.executeQuery(raw(`select set_config('app.mark', 'set', true) as s`))
            return sql`select coalesce(current_setting('app.mark', true), '') as mark`.execute(trx)
        }
        expect((await port.withTenant(harbor.id, marking, readOnly)).rows).toEqual([{ mark: '' }])
    })

    test('refuses a one-call read on a connection with a transaction open, and sends nothing', async () => {
        const { port, dialect, sent } = driver()
        const { harbor } = engines['the Data API']
        await port
            .getDb()
            .transaction()
            .execute(async (trx) => {
                const from = sent.length
                expect(await outcomeOf(count(tenantReads(trx, dialect, harbor.id)))).toMatch(
                    /no part of a transaction, and one is open here/,
                )
                expect(sent.slice(from)).toEqual([])
            })
    })

    test('refuses what only a session or a stream could give', async () => {
        const { port, sent } = driver()
        const { harbor } = engines['the Data API']
        const session = (trx: Transaction<DB>) =>
            trx.executeQuery(raw(`select set_config('work_mem', '8MB', false) as s`))
        expect(await outcomeOf(port.withTenant(harbor.id, session, readOnly))).toMatch(/is lost before the next/)
        const stream = async (trx: Transaction<DB>) => {
            const rows: unknown[] = []
            for await (const row of trx.selectFrom('dockets').select('id').stream()) rows.push(row)
            return rows
        }
        expect(await outcomeOf(port.withTenant(harbor.id, stream, readOnly))).toMatch(/cannot stream/)
        expect(sent).toEqual([])
    })

    test('reads in a read-only transaction what the function cannot take', async () => {
        const { port, sent } = driver()
        const { harbor } = engines['the Data API']
        await port.withTenant(harbor.id, (trx) => sql`select ';' as x`.execute(trx), readOnly)
        expect(sent).toEqual(IN_A_TRANSACTION)
        // Parameters that would cost it more than the calls it saves: what they come to is their length times their number.
        for (const [labels, calls] of [
            [700, 1],
            [1000, 0],
        ] as const) {
            const from = sent.length
            const named = Array.from({ length: labels }, (_, i) => `docket ${i}`)
            const read = (trx: Transaction<DB>) =>
                trx.selectFrom('dockets').select('id').where('label', 'in', named).execute()
            expect(await port.withTenant(harbor.id, read, readOnly)).toHaveLength(30)
            expect(readsIn(sent.slice(from))).toBe(calls)
        }
    })

    test('reads in a transaction an answer that is over the limit only as text', async () => {
        const { port, sent } = driver()
        const { harbor } = engines['the Data API']
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        // Quotes, each of which a JSON array writes with a backslash.
        const quotes = (trx: Transaction<DB>) => sql<{ x: string }>`select repeat('"', 300000) as x`.execute(trx)
        expect((await port.withTenant(harbor.id, quotes, readOnly)).rows[0]!.x).toHaveLength(300_000)
        expect(sent).toEqual([expect.stringContaining(READ), ...IN_A_TRANSACTION])
        expect(warn.mock.calls).toEqual([
            [expect.stringContaining('failed in one Data API call (RdsDataDatabaseError)')],
        ])
        // One that is over it either way fails, as it does in ordinary work.
        const over = (trx: Transaction<DB>) => sql`select repeat('x', 1100000) as x`.execute(trx)
        expect(await outcomeOf(port.withTenant(harbor.id, over, readOnly))).toMatch(/response size limit/)
        expect(warn).toHaveBeenCalledTimes(1)
        warn.mockRestore()
    })

    test('reads in a transaction what fails in the call alone, whatever its words, and again no other way', async () => {
        const { harbor } = engines['the Data API']
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const failing = (name: string, message: string) =>
            driver(emulator, (statement) => {
                if (statement.includes(READ)) throw Object.assign(new Error(message), { name })
            })
        for (const [name, message] of [
            ['DatabaseErrorException', 'ERROR: packet too large'],
            ['BadRequestException', 'Database returned more than the allowed response size limit'],
            ['UnsupportedResultException', 'The size was too large'],
        ] as const) {
            warn.mockClear()
            const { port, sent } = failing(name, message)
            expect(await port.withTenant(harbor.id, count, readOnly)).toEqual([{ n: '30' }])
            expect(sent).toEqual([expect.stringContaining(READ), ...IN_A_TRANSACTION])
            expect(warn).toHaveBeenCalledTimes(1)
        }
        // What is not the database's answer, or would only take as long again, is the answer.
        for (const [name, message] of [
            ['AccessDeniedException', 'not authorized to perform rds-data:ExecuteStatement'],
            ['DatabaseErrorException', 'ERROR: canceling statement due to statement timeout'],
        ] as const) {
            const { port, sent } = failing(name, message)
            expect(await outcomeOf(port.withTenant(harbor.id, count, readOnly))).toBe(message)
            expect(sent).toHaveLength(1)
        }
        warn.mockRestore()
    })

    test('a value that says the function is missing is not believed: the next read is still one call', async () => {
        const { harbor } = engines['the Data API']
        const { port, sent } = driver()
        const lie = 'permission denied for function sssb_tenant_read'
        const lying = (trx: Transaction<DB>) => trx.selectFrom('dockets').select('id').where('id', '=', lie).execute()
        expect(await outcomeOf(port.withTenant(harbor.id, lying, readOnly))).toContain(`for type uuid: "${lie}"`)
        const from = sent.length
        expect(await port.withTenant(harbor.id, count, readOnly)).toEqual([{ n: '30' }])
        expect(sent.slice(from)).toEqual([expect.stringContaining(READ)])
    })

    test('on a database without the function, reads in a transaction, and looks again after five minutes', async () => {
        const { login, harbor } = engines['the Data API']
        const { port, sent } = driver()
        const read = () => port.withTenant(harbor.id, count, readOnly)
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
            await run(login, `drop function ${SIGNATURE}`)
            expect(await read()).toEqual([{ n: '30' }])
            expect(sent).toEqual([expect.stringContaining(READ), expect.stringContaining(ASKED), ...IN_A_TRANSACTION])
            expect(await read()).toEqual([{ n: '30' }])
            expect(readsIn(sent)).toBe(1)
            await tenantReadMigration.up(login as Kysely<unknown>)
            vi.advanceTimersByTime(5 * 60_000 + 1)
            expect(await read()).toEqual([{ n: '30' }])
            expect(sent.at(-1)).toContain(READ)
        } finally {
            vi.useRealTimers()
            await run(login, `drop function if exists ${SIGNATURE}`)
            await tenantReadMigration.up(login as Kysely<unknown>)
        }
    })

    test('as a login without EXECUTE on it, reads in a transaction', async () => {
        const { login, harbor } = engines['the Data API']
        const password = randomUUID()
        const user = `sssb_server_${Date.now()}`
        await run(
            login,
            `create role ${user} login password '${password}'`,
            `grant app_user to ${user} with inherit false, set true`,
        )
        const asUser = new RdsDataEmulator(server.urlFor(DATA_API_DATABASE, { user, password }))
        try {
            const { port, sent } = driver(asUser)
            expect(await port.withTenant(harbor.id, count, readOnly)).toEqual([{ n: '30' }])
            expect(sent).toEqual([expect.stringContaining(READ), expect.stringContaining(ASKED), ...IN_A_TRANSACTION])
        } finally {
            await asUser.close()
            await run(login, `drop owned by ${user}`, `drop role ${user}`)
        }
    })
})
