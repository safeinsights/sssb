import { personalData } from '@sssb/app-config/personal-data'
import { strFromU8, unzipSync } from 'fflate'
import { type Kysely, sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { EMULATED_ARNS } from '../adapters/real/contract-data-api'
import { CONTRACT_SSL, type ContractServer, startContractServer } from '../adapters/real/contract-postgres'
import { createRealDb } from '../adapters/real/db'
import { createRealDataApiDb } from '../adapters/real/db-data-api'
import type { RdsDataCommand } from '../adapters/real/rds-data-dialect'
import { RdsDataEmulator } from '../adapters/real/rds-data-emulator'
import type { AnyAppPersonalData } from '../core/personal-data'
import { readFrameworkExport } from '../db/personal-data-export'
import { readInventoryExport } from '../db/personal-data-inventory'
import type { DB } from '../db/schema'
import type { DbPort } from '../ports/db'
import type { StoragePort } from '../ports/storage'
import { type PersonalDataDeps, requestExport, runPersonalDataRequest } from './personal-data'

// Nobody is notified here; the fan-out's deferred channels would reach the adapter registry.
vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

/*
 * A PERSON'S COPY OF THEIR DATA, PAST THE SIZE OF ONE ANSWER (safeinsights/sssb#1378). The RDS Data API answers with at
 * most 1 MiB, and each table used to be read whole: a person with enough rows never got their copy. Every read here goes
 * through the driver and its emulator, and is held to what plain SQL over `pg` says the person's rows are.
 */

const DATABASE = 'sssb_copy_size'
const MIB = 1024 * 1024
const ME = 'fixture-hand'
const MAIL = 'Hand@Example.test'
const PERSON = { userId: ME, emails: [MAIL] }

let server: ContractServer
let emulator: RdsDataEmulator
let db: DbPort
let pg: DbPort
let observer: Kysely<DB>
let harbor = ''
let lakeside = ''
let depot = ''

/** What `db` sent: each statement's text and the bytes of its answer. */
const sent: { sql: string; answer: number }[] = []
/** Run before each statement of `db`'s is sent. */
let before: (sql: string) => Promise<void> = async () => undefined

const id = async (query: ReturnType<typeof sql<{ id: string }>>) => (await query.execute(observer)).rows[0]!.id
const run = (query: ReturnType<typeof sql>) => query.execute(observer)

beforeAll(async () => {
    server = await startContractServer('sssb-copy-size')
    // In UTF-8, as a deployment's is: the contract server takes its databases' encoding from the machine, and one without
    // a locale gives SQL_ASCII, where Postgres cuts and measures text by bytes and knows no characters.
    const admin = server.connectAsSuperuser(server.maintenanceDatabase)
    await sql`DROP DATABASE IF EXISTS ${sql.id(DATABASE)} WITH (FORCE)`.execute(admin)
    await sql`CREATE DATABASE ${sql.id(DATABASE)} TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C'`.execute(admin)
    await admin.destroy()
    pg = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await pg.migrateToLatest()
    observer = server.connectAsSuperuser(DATABASE)
    emulator = new RdsDataEmulator(server.urlFor(DATABASE))
    db = createRealDataApiDb({
        ...EMULATED_ARNS,
        database: DATABASE,
        client: {
            send: async (command: RdsDataCommand) => {
                const text = 'sql' in command.input ? (command.input.sql ?? '') : ''
                if (text) await before(text)
                const answer = (await emulator.send(command)) as { records?: unknown }
                if (text) sent.push({ sql: text, answer: Buffer.byteLength(JSON.stringify(answer.records ?? [])) })
                return answer
            },
        },
    })
    harbor = await id(sql`INSERT INTO tenants (slug, name) VALUES ('harbor', 'Harbor') RETURNING id`)
    lakeside = await id(sql`INSERT INTO tenants (slug, name) VALUES ('lakeside', 'Lakeside') RETURNING id`)
    depot = await id(
        sql`INSERT INTO organizations (tenant_id, slug, name) VALUES (${harbor}::uuid, 'depot', 'Depot') RETURNING id`,
    )
}, 120_000)

afterAll(async () => {
    await pg?.getDb().destroy()
    await observer?.destroy()
    await emulator?.close()
    await server?.stop()
})

beforeEach(async () => {
    before = async () => undefined
    sent.length = 0
    await run(sql`TRUNCATE audit_events, inbound_emails, dockets, notifications, jobs CASCADE`)
})

/** An inventory of one table of the test's own, whose `owner` names the person. */
const inventoryOf = (table: string, columns: string[]) =>
    ({
        policy: { selfErase: 'none', holdDays: 0, notifyDuringHold: 'none', selfExport: true },
        tables: [{ table, match: { owner: 'id' }, rows: 'delete', export: { section: table, columns } }],
        noPersonalData: [],
        covers: [],
    }) as unknown as AnyAppPersonalData

const docket = (body: ReturnType<typeof sql>, many = 1, by = ME, tenant = harbor) =>
    run(sql`INSERT INTO dockets (tenant_id, org_id, label, body, created_by_user_id)
        SELECT ${tenant}::uuid, ${depot}::uuid, 'docket ' || g, ${body}, ${by} FROM generate_series(1, ${many}::int) g`)
/** Rows by their id: an app table's come in no order of their own over `pg`, and in the key's from the pages. */
const byId = (rows: Record<string, unknown>[]) => [...rows].sort((a, b) => (String(a['id']) < String(b['id']) ? -1 : 1))
const dockets = async (port: DbPort) =>
    byId((await readInventoryExport(port, harbor, PERSON)).find((part) => part.table === 'dockets')!.rows)
/** What the copy must hold of `dockets`, read whole over `pg`, by plain SQL. */
const theirDockets = async () =>
    (
        await sql<Record<string, unknown>>`SELECT id, org_id, label, body, status, due_on, created_at FROM dockets
            WHERE tenant_id = ${harbor}::uuid AND created_by_user_id = ${ME} ORDER BY id`.execute(pg.getDb())
    ).rows

describe('a copy past the size of one answer, over the RDS Data API', () => {
    test('of 20,000 audit rows, 200 mails of 30 KB and 5,000 app rows is complete, in order, and theirs alone', async () => {
        const events = (many: number, actor: string, tenant = harbor) =>
            run(sql`INSERT INTO audit_events (tenant_id, org_id, actor_user_id, action, subject_type, credential_kind, at)
                SELECT ${tenant}::uuid, ${depot}::uuid, ${actor}, 'docket.' || g, 'Docket', 'session',
                       timestamptz '2026-01-01T00:00:00Z' + (random() * 1e6)::int * interval '1 microsecond'
                FROM generate_series(1, ${many}::int) g`)
        const mails = (many: number, from: string, tenant = harbor) =>
            run(sql`INSERT INTO inbound_emails (tenant_id, org_id, from_email, to_email, subject, body_text, body_html, created_at)
                SELECT ${tenant}::uuid, ${depot}::uuid, ${from}, 'desk@example.test', 'mail ' || g, repeat('text ', 400),
                       '<p class="x">' || repeat('é' || chr(10) || '"q" ', 5000) || g || '</p>',
                       timestamptz '2026-01-01T00:00:00Z' + (random() * 1e6)::int * interval '1 microsecond'
                FROM generate_series(1, ${many}::int) g`)
        await events(20_000, ME)
        await mails(200, 'hand@example.test')
        await docket(sql`repeat('b', 400) || g`, 5_000)
        // Someone else's, and the same person's in another tenant: neither is in the copy.
        await events(500, 'fixture-crew')
        await events(500, ME, lakeside)
        await mails(5, 'crew@example.test')
        await mails(5, 'hand@example.test', lakeside)
        await docket(sql`'not theirs'`, 200, 'fixture-crew')
        await docket(sql`'elsewhere'`, 200, ME, lakeside)

        const copy = await readFrameworkExport(db, harbor, PERSON)
        const order = sql`ORDER BY at ASC, id ASC`
        const audit = await sql<{ action: string; at: Date }>`SELECT action, at FROM audit_events
            WHERE tenant_id = ${harbor}::uuid AND actor_user_id = ${ME} ${order}`.execute(pg.getDb())
        expect(copy.sections.activity).toHaveLength(20_000)
        expect(copy.sections.activity).toEqual(
            audit.rows.map(({ action, at }) => ({
                org_id: depot,
                action,
                subject_type: 'Docket',
                credential_kind: 'session',
                at: at.toISOString(),
            })),
        )
        const inbound = await sql<Record<string, unknown> & { created_at: Date }>`
            SELECT id, org_id, from_email, subject, body_text, body_html, status, created_at FROM inbound_emails
            WHERE tenant_id = ${harbor}::uuid AND from_email = 'hand@example.test'
            ORDER BY created_at ASC, id ASC`.execute(pg.getDb())
        expect(copy.sections.inboundMail).toEqual(
            inbound.rows.map(({ created_at, ...row }) => ({ ...row, received_at: created_at.toISOString() })),
        )
        expect(await dockets(db)).toEqual(await theirDockets())
        // The same, whichever way the database is reached.
        expect(await readFrameworkExport(pg, harbor, PERSON)).toEqual(copy)
        expect(await dockets(pg)).toEqual(await theirDockets())
        for (const { answer } of sent) expect(answer).toBeLessThan(MIB)
        // What it costs, the begins and commits aside, on a server that has just started: about 70 statements.
        expect(sent.length).toBeLessThan(80)
    }, 60_000)

    test('of a tenant with 12,000 teams names each, in slug order', async () => {
        await run(sql`INSERT INTO organizations (tenant_id, slug, name)
            SELECT ${lakeside}::uuid, 'team-' || g, 'Team ' || g FROM generate_series(1, 12000) g`)
        const whole = await sql<{ id: string; slug: string; name: string }>`SELECT id, slug, name FROM organizations
            WHERE tenant_id = ${lakeside}::uuid ORDER BY slug`.execute(pg.getDb())
        const { teams } = await readFrameworkExport(db, lakeside, PERSON)
        expect([...teams].map(([team, { slug, name }]) => ({ id: team, slug, name }))).toEqual(whole.rows)
    })
})

describe('a person whose copy could not be made before', () => {
    test('asks again, and gets it: a blocked export is made by its next run', async () => {
        await run(sql`INSERT INTO audit_events (tenant_id, org_id, actor_user_id, action, subject_type)
            SELECT ${harbor}::uuid, ${depot}::uuid, ${ME}, 'docket.filed', 'Docket' FROM generate_series(1, 7000)`)
        const objects = new Map<string, Uint8Array>()
        const storage = {
            put: async (key: string, body: Uint8Array) => void objects.set(key, body),
            list: async (prefix: string) => [...objects.keys()].filter((key) => key.startsWith(prefix)),
            delete: async (keys: readonly string[]) => keys.forEach((key) => objects.delete(key)),
        } as unknown as StoragePort
        const auth = { findAccount: async () => ({ id: ME, name: 'Hand', emails: [MAIL.toLowerCase()] }) }
        const deps = {
            db,
            auth,
            storage,
            inventory: personalData,
            notify: null,
            erasureLog: null,
        } as unknown as PersonalDataDeps
        const T0 = new Date('2026-12-29T12:00:00.000Z')
        const actor = { userId: ME, credential: { kind: 'session' as const, id: null } }
        const ask = () =>
            requestExport(deps, { tenantId: harbor, orgId: depot, actor, by: 'self', subjectUserId: ME, now: T0 })
        const { request } = await ask()
        // What five failed runs on an earlier release, and the sixth that gave up, left.
        await run(sql`UPDATE personal_data_requests SET state = 'blocked', attempts = 6, last_error = 'export.timeout',
            next_run_at = ${T0.toISOString()}::timestamptz + interval '7 days' WHERE id = ${request.id}::uuid`)
        expect((await ask()).request).toMatchObject({ id: request.id, state: 'requested' })
        expect(await runPersonalDataRequest(db, harbor, request.id, deps, T0)).toEqual({ outcome: 'done' })
        const files = unzipSync([...objects.values()][0]!)
        // The 7,000, and their two asks, which are on their trail too.
        const activity = JSON.parse(strFromU8(files['sections/activity.json']!)) as { teams: { rows: unknown[] }[] }
        expect(activity.teams[0]!.rows.length).toBe(7_002)
    }, 60_000)
})

describe('a row larger than one answer', () => {
    test('is read in pieces, exactly, whatever its characters, with the rows about it', async () => {
        await docket(sql`'before'`, 3)
        // 3 million characters of one, two, three and four bytes, with what JSON escapes, and a control character.
        await docket(sql`repeat('a"\\é記🚢' || chr(10) || chr(1), 375000)`)
        await docket(sql`'after'`, 3)
        const rows = await dockets(db)
        expect(rows.length).toBe(7)
        expect(rows).toEqual(await theirDockets())
        expect(await dockets(pg)).toEqual(await theirDockets())
        for (const { answer } of sent) expect(answer).toBeLessThan(MIB)
    }, 60_000)

    test('of a mail is in the copy whole, text and HTML', async () => {
        await run(sql`INSERT INTO inbound_emails (tenant_id, org_id, from_email, to_email, subject, body_text, body_html)
            VALUES (${harbor}::uuid, ${depot}::uuid, 'hand@example.test', 'd@example.test', 'large',
                    repeat('t', 1500000), repeat('<b>h</b>', 250000))`)
        const [mail] = (await readFrameworkExport(db, harbor, PERSON)).sections.inboundMail
        expect(mail).toMatchObject({
            subject: 'large',
            body_text: 't'.repeat(1_500_000),
            body_html: '<b>h</b>'.repeat(250_000),
        })
    }, 60_000)

    test('that changes between two pieces is read again: one version of it, never parts of two', async () => {
        await docket(sql`repeat('1', 2000000)`)
        let changed = false
        before = async (text) => {
            if (changed || !/substr\(/i.test(text)) return
            if (!sent.some((call) => /substr\(/i.test(call.sql))) return
            changed = true
            await run(sql`UPDATE dockets SET label = 'second', body = repeat('2', 2000000)`)
        }
        const rows = await dockets(db)
        expect(changed).toBe(true)
        expect(rows).toEqual(await theirDockets())
        expect(rows[0]).toMatchObject({ label: 'second' })
    }, 60_000)

    test('that changes and changes back between its pieces is still one version', async () => {
        await docket(sql`repeat('1', 3000000)`)
        let pieces = 0
        before = async (text) => {
            if (!/substr\(/i.test(text)) return
            pieces += 1
            if (pieces === 2) await run(sql`UPDATE dockets SET body = repeat('2', 3000000)`)
            if (pieces === 3) await run(sql`UPDATE dockets SET body = repeat('1', 3000000)`)
        }
        expect((await dockets(db))[0]!['body']).toBe('1'.repeat(3_000_000))
        expect(pieces, 'started again').toBeGreaterThan(5)
    }, 60_000)

    test('that is deleted between two pieces is left out, and the rest is read', async () => {
        await docket(sql`repeat('1', 2000000)`)
        await docket(sql`'kept'`)
        let gone = false
        before = async (text) => {
            if (gone || !sent.some((call) => /substr\(/i.test(call.sql)) || !/substr\(/i.test(text)) return
            gone = true
            await run(sql`DELETE FROM dockets WHERE body LIKE '11%'`)
        }
        expect((await dockets(db)).map((row) => row['body'])).toEqual(['kept'])
        expect(gone).toBe(true)
    }, 60_000)

    test('of other types keeps each value as `pg` gives it', async () => {
        await run(sql`CREATE TABLE IF NOT EXISTS crates (id bigint PRIMARY KEY, tenant_id uuid NOT NULL, owner text NOT NULL,
            doc jsonb, raw bytea, tags text[], weight numeric, at timestamptz, small text)`)
        await run(sql`GRANT SELECT ON crates TO app_user`)
        await run(sql`INSERT INTO crates SELECT 9007199254740993, ${harbor}::uuid, ${ME},
            jsonb_build_object('note', repeat('n"', 600000), 'n', 1.5), decode(repeat('00ff10', 300000), 'hex'),
            ARRAY['a', 'b,c'], 1.10, '2026-01-01T00:00:00.123Z', 's'`)
        const crates = inventoryOf('crates', ['id', 'doc', 'raw', 'tags', 'weight', 'at', 'small'])
        const read = async (port: DbPort) => (await readInventoryExport(port, harbor, PERSON, crates))[0]!.rows
        const whole = await sql<
            Record<string, unknown>
        >`SELECT id, doc, raw, tags, weight, at, small FROM crates`.execute(pg.getDb())
        try {
            expect(await read(db)).toEqual(whole.rows)
            expect(await read(pg)).toEqual(whole.rows)
        } finally {
            await run(sql`DROP TABLE crates`)
        }
    }, 60_000)
})

describe('what a copy costs', () => {
    test('over `pg`, whose answers have no limit, one statement a table, however large its rows', async () => {
        await docket(sql`repeat('b', 3000000)`, 5)
        await docket(sql`'small'`, 3_000)
        const asked: string[] = []
        const copy = await readFrameworkExport(pg, harbor, PERSON, (table) => void asked.push(table))
        const rows = await readInventoryExport(pg, harbor, PERSON, undefined, (table) => void asked.push(table))
        expect(asked.length).toBe(new Set(asked).size)
        expect(asked).toHaveLength(Object.keys(copy.sections).length + 1 + rows.length)
    })

    test('over the Data API, a small one a statement a table, and three or four for each row of a megabyte', async () => {
        await docket(sql`'small'`, 100)
        const asked: string[] = []
        await readInventoryExport(db, harbor, PERSON, undefined, (table) => void asked.push(table))
        expect(asked).toEqual(['dockets', 'docket_stamps', 'docket_watches'])
        await docket(sql`repeat('<p>one</p>', 110000)`, 20)
        asked.length = 0
        await readInventoryExport(db, harbor, PERSON, undefined, (table) => void asked.push(table))
        // The try that finds they do not fit, the listing, a page of the small ones, and each large one's.
        expect(asked.filter((table) => table === 'dockets').length).toBeLessThanOrEqual(3 + 20 * 4)
    }, 60_000)

    test('a row of 20 MB is read in a time that grows with it, not with its square', async () => {
        await docket(sql`repeat('<p>one</p>', 2000000)`)
        const started = performance.now()
        const [row] = await dockets(db)
        expect((row!['body'] as string).length).toBe(20_000_000)
        // Half a second or so here; twelve when every piece was held to a digest of the whole row.
        expect(performance.now() - started).toBeLessThan(6_000)
    }, 60_000)
})

describe('rows of every size, mixed, under a small limit', () => {
    // The limit is the port's to say, so a small one shows in kilobytes what a mebibyte would in hundreds of megabytes: a
    // row many times larger than an answer, first, last and between, and listings that are cut and go on.
    test.each([8, 16, 64])(
        'of %i KB are all read, each once and unchanged, in answers within it',
        async (kilobytes) => {
            const limit = kilobytes * 1024
            const sizes = Array.from(
                { length: 200 },
                (_, i) => [0, 40, 300, 900, 4_000, 15_000, 70_000, 400_000][(i * 7 + (i >> 3)) % 8]!,
            )
            await run(sql`INSERT INTO dockets (id, tenant_id, org_id, label, body, created_by_user_id)
            SELECT md5(n::text)::uuid, ${harbor}::uuid, ${depot}::uuid, 'docket ' || n, left(repeat('é"' || n || chr(10), size), size), ${ME}
            FROM unnest(${sizes}::int[]) WITH ORDINALITY AS sized(size, n)`)
            const small = { ...db, maxAnswerBytes: limit }
            const [read, whole] = [await dockets(small), await theirDockets()]
            expect(read.length).toBe(sizes.length)
            // Compared by their text, so that a failure says which and not a hundred megabytes of them.
            expect(
                read.filter((row, n) => JSON.stringify(row) !== JSON.stringify(whole[n])).map((row) => row['id']),
            ).toEqual([])
            for (const { sql: text, answer } of sent) {
                if (/"dockets"/.test(text)) expect(answer, text.slice(0, 60)).toBeLessThanOrEqual(limit)
            }
        },
        60_000,
    )

    test('and one row alone, many times the limit, is not taken for the end', async () => {
        await docket(sql`repeat('1', 3000000)`)
        const rows = await dockets({ ...db, maxAnswerBytes: 8 * 1024 })
        expect(rows.map((row) => (row['body'] as string).length)).toEqual([3_000_000])
    }, 60_000)
})

describe('a person with a great many medium rows', () => {
    test('has them listed in answers that fit: 5,000 of 60 KB', async () => {
        // Kept small on disk by what they repeat; an answer holds each at its full size.
        await docket(sql`repeat('0123456789', 6000)`, 5_000)
        let rows = 0
        const listings = () => sent.filter((call) => /array_agg/.test(call.sql))
        const stop = new Error('enough')
        // Only the listings are of interest, not the 300 MB of rows: the first page after them stops the read.
        const reading = () => {
            if (listings().length > 0) throw stop
        }
        await expect(readInventoryExport(db, harbor, PERSON, undefined, reading)).rejects.toThrow(stop)
        for (const { answer } of listings()) {
            expect(answer).toBeLessThan(MIB)
            rows += 1
        }
        expect(rows).toBeGreaterThan(0)
    }, 60_000)
})

describe('an app table of another shape', () => {
    /** Makes `table` with `rows`, reads the person's of it both ways, and drops it. */
    const both = async (table: string, columns: string[], make: ReturnType<typeof sql>[], grant = sql`SELECT`) => {
        try {
            for (const statement of make) await run(statement)
            await run(sql`GRANT ${grant} ON ${sql.table(table)} TO app_user`)
            const read = async (port: DbPort) =>
                (await readInventoryExport(port, harbor, PERSON, inventoryOf(table, columns)))[0]!.rows
            return { viaDataApi: await read(db), viaPg: await read(pg) }
        } finally {
            await run(sql`DROP TABLE IF EXISTS ${sql.table(table)}`)
        }
    }
    const byText = (rows: Record<string, unknown>[]) => rows.map((row) => JSON.stringify(row)).sort()

    test('keyed by an instant, whose microseconds JavaScript loses, has no row twice', async () => {
        const { viaDataApi, viaPg } = await both(
            'tides',
            ['id'],
            [
                sql`CREATE TABLE tides (id timestamptz PRIMARY KEY, tenant_id uuid NOT NULL, owner text NOT NULL)`,
                sql`INSERT INTO tides SELECT timestamptz '2026-01-01T00:00:00Z' + g * interval '1 microsecond', ${harbor}::uuid, ${ME}
                FROM generate_series(1, 4500) g`,
            ],
        )
        expect(viaDataApi).toHaveLength(4_500)
        expect(byText(viaDataApi)).toEqual(byText(viaPg))
    })

    test('keyed by a long text, with capitals and accents, is read whole', async () => {
        const { viaDataApi, viaPg } = await both(
            'buoys',
            ['n'],
            [
                sql`CREATE TABLE buoys (id text PRIMARY KEY, tenant_id uuid NOT NULL, owner text NOT NULL, n int)`,
                sql`INSERT INTO buoys SELECT chr(64 + g % 60) || 'É"' || repeat('k', 600) || g, ${harbor}::uuid, ${ME}, g
                FROM generate_series(1, 4000) g`,
            ],
        )
        expect(viaDataApi).toHaveLength(4_000)
        expect(byText(viaDataApi)).toEqual(byText(viaPg))
    })

    test('whose id the app may not read, or that lists a column twice, is read as it was', async () => {
        const make = [
            sql`CREATE TABLE cargoes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, owner text NOT NULL, n int)`,
            sql`INSERT INTO cargoes (tenant_id, owner, n) SELECT ${harbor}::uuid, ${ME}, g FROM generate_series(1, 50) g`,
        ]
        const { viaDataApi, viaPg } = await both('cargoes', ['n', 'n'], make, sql`SELECT (tenant_id, owner, n)`)
        expect(viaDataApi).toHaveLength(50)
        expect(byText(viaDataApi)).toEqual(byText(viaPg))
    })

    test.each([
        ['150 columns with the longest names, and more than one answer', 150, 700],
        ['600 columns, a few rows of them', 600, 3],
    ])(
        'of %s is read',
        async (_name, many, rows) => {
            const columns = Array.from({ length: many }, (_, n) =>
                `a_column_named_${n}_`.padEnd(many > 150 ? 0 : 63, 'x'),
            )
            const { viaDataApi, viaPg } = await both('manifests', columns, [
                sql`CREATE TABLE manifests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, owner text NOT NULL,
                ${sql.join(columns.map((column) => sql`${sql.ref(column)} text DEFAULT 'some words'`))})`,
                sql`INSERT INTO manifests (tenant_id, owner) SELECT ${harbor}::uuid, ${ME} FROM generate_series(1, ${rows}::int) g`,
                ...(many > 150
                    ? []
                    : [
                          sql`UPDATE manifests SET ${sql.ref(columns[3]!)} = repeat('large', 300000) WHERE id = (SELECT id FROM manifests LIMIT 1)`,
                      ]),
            ])
            expect(viaDataApi).toHaveLength(rows)
            expect(byText(viaDataApi)).toEqual(byText(viaPg))
        },
        60_000,
    )

    test('of domains over domains gives each large value as itself', async () => {
        const { viaDataApi, viaPg } = await both(
            'seals',
            ['id', 'doc', 'raw'],
            [
                sql`DROP DOMAIN IF EXISTS outer_doc, inner_doc, outer_raw, inner_raw`,
                sql`CREATE DOMAIN inner_doc AS jsonb`,
                sql`CREATE DOMAIN outer_doc AS inner_doc`,
                sql`CREATE DOMAIN inner_raw AS bytea`,
                sql`CREATE DOMAIN outer_raw AS inner_raw`,
                sql`CREATE TABLE seals (id int PRIMARY KEY, tenant_id uuid NOT NULL, owner text NOT NULL, doc outer_doc, raw outer_raw)`,
                sql`INSERT INTO seals SELECT 1, ${harbor}::uuid, ${ME}, jsonb_build_object('note', repeat('é"', 600000)),
                decode(repeat('00ff10', 300000), 'hex')`,
            ],
        )
        expect(viaDataApi[0]!['doc']).toEqual(viaPg[0]!['doc'])
        expect(Buffer.compare(viaDataApi[0]!['raw'] as Buffer, viaPg[0]!['raw'] as Buffer)).toBe(0)
    }, 60_000)

    test('with a large array beside a large text keeps the array an array', async () => {
        const { viaDataApi, viaPg } = await both(
            'holds',
            ['id', 'tags', 'counts', 'note'],
            [
                sql`CREATE TABLE holds (id int PRIMARY KEY, tenant_id uuid NOT NULL, owner text NOT NULL, tags text[], counts int[], note text)`,
                sql`INSERT INTO holds SELECT 1, ${harbor}::uuid, ${ME}, array_agg('tag, "' || g), array_agg(g), repeat('n', 1500000)
                FROM generate_series(1, 30000) g`,
            ],
        )
        expect(viaDataApi).toEqual(viaPg)
    }, 60_000)
})

describe('a table keyed by a number', () => {
    test('past what a JavaScript number holds exactly is read by it, once each', async () => {
        await run(
            sql`CREATE TABLE IF NOT EXISTS moorings (id bigint PRIMARY KEY, tenant_id uuid NOT NULL, owner text NOT NULL)`,
        )
        await run(sql`GRANT SELECT ON moorings TO app_user`)
        await run(
            sql`INSERT INTO moorings SELECT 9007199254740990 + g, ${harbor}::uuid, ${ME} FROM generate_series(1, 4500) g`,
        )
        const moorings = inventoryOf('moorings', ['id'])
        try {
            for (const port of [db, pg]) {
                const ids = byId((await readInventoryExport(port, harbor, PERSON, moorings))[0]!.rows).map(
                    (row) => row['id'],
                )
                expect(ids).toEqual(Array.from({ length: 4_500 }, (_, i) => String(9007199254740991n + BigInt(i))))
            }
        } finally {
            await run(sql`DROP TABLE moorings`)
        }
    })
})

describe('a row written or erased while a table is read in pages', () => {
    /** Runs `change` between the first page of dockets and the second. */
    const between = (change: () => Promise<unknown>) => {
        let done = false
        before = async (text) => {
            const pages = sent.filter((call) => /"dockets"/.test(call.sql)).length
            if (done || pages < 1 || !/"dockets"/.test(text)) return
            done = true
            await change()
        }
        return () => done
    }

    test('is never in the copy twice, and every row that stood throughout is in it', async () => {
        await docket(sql`repeat('b', 900)`, 3_000)
        const stood = (await theirDockets()).map((row) => row['id'])
        const happened = between(async () => {
            await run(sql`UPDATE dockets SET body = body || ' changed'`)
            await docket(sql`'added'`, 200)
        })
        const rows = await dockets(db)
        expect(happened()).toBe(true)
        const ids = rows.map((row) => row['id'])
        expect(new Set(ids).size).toBe(ids.length)
        expect(ids).toEqual(expect.arrayContaining(stood.slice(0, 50)))
        expect(stood.filter((one) => !ids.includes(one))).toEqual([])
    }, 60_000)

    test('erased meanwhile: no later page holds the person', async () => {
        await docket(sql`repeat('b', 900)`, 3_000)
        const happened = between(() => run(sql`UPDATE dockets SET created_by_user_id = 'erased:x'`))
        const rows = await dockets(db)
        expect(happened()).toBe(true)
        expect(rows.length).toBeLessThan(3_000)
    })
})

describe('a table whose primary key is not `id` alone', () => {
    test('is read whole, as before, and fails by name past the size of one answer', async () => {
        await run(sql`CREATE TABLE IF NOT EXISTS berths (tenant_id uuid NOT NULL, owner text NOT NULL, n int NOT NULL, note text,
            PRIMARY KEY (tenant_id, owner, n))`)
        await run(sql`GRANT SELECT ON berths TO app_user`)
        const berths = inventoryOf('berths', ['n', 'note'])
        const fill = (many: number) =>
            run(sql`INSERT INTO berths SELECT ${harbor}::uuid, ${ME}, g, repeat('n', 1000)
                FROM generate_series(1, ${many}::int) g ON CONFLICT DO NOTHING`)
        try {
            await fill(500)
            expect((await readInventoryExport(db, harbor, PERSON, berths))[0]!.rows).toHaveLength(500)
            await fill(2_000)
            expect((await readInventoryExport(pg, harbor, PERSON, berths))[0]!.rows).toHaveLength(2_000)
            const reading: string[] = []
            await expect(
                readInventoryExport(db, harbor, PERSON, berths, (what) => void reading.push(what)),
            ).rejects.toThrow()
            expect(reading.at(-1)).toBe('berths')
        } finally {
            await run(sql`DROP TABLE berths`)
        }
    })
})
