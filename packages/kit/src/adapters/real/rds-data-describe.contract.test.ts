import { randomUUID } from 'node:crypto'
import { ExecuteStatementCommand } from '@aws-sdk/client-rds-data'
import { AbortedTransactionError, sql, type Kysely, type RawBuilder } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { down, up } from '../../db/migrations/0047_describe_statement'
import type { DB } from '../../db/schema'
import type { DbPort } from '../../ports/db'
import { EMULATED_ARNS } from './contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'
import { createRealDataApiDb } from './db-data-api'
import { BUILT_IN_CASTS, statedTypes } from './rds-data-casts'
import type { RdsDataCommand } from './rds-data-dialect'
import { RdsDataEmulator } from './rds-data-emulator'

/**
 * How the RDS Data API dialect learns a statement's parameter types (safeinsights/sssb#1230), on real Postgres: from
 * `public.sssb_describe` (migration 0047) in one call, from the statement's own casts in none; and what it never does:
 * run a second statement, share across a transaction, or keep a type a transaction has changed. The transport's other
 * behaviour, its type battery included, is ./rds-data.contract.test.ts.
 */

const DATABASE = 'sssb_data_api_describe'
/** No migrator runs here: a database whose server was deployed first. */
const UNMIGRATED = 'sssb_data_api_undescribed'

let server: ContractServer
let emulator: RdsDataEmulator
let viaPg: DbPort

beforeAll(async () => {
    server = await startContractServer('sssb-data-api-describe')
    await server.recreateDatabase(DATABASE)
    await server.recreateDatabase(UNMIGRATED)
    viaPg = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await viaPg.migrateToLatest()
    emulator = new RdsDataEmulator(server.urlFor(DATABASE))
}, 120_000)

afterAll(async () => {
    await viaPg?.getDb().destroy()
    await emulator?.close()
    await server?.stop()
})

/** A driver that has learned nothing yet, with what it sends; `before` may hold a statement back or fail it. */
function driver(
    before: (statement: string) => Promise<void> | void = () => undefined,
    on: { emulator: RdsDataEmulator; database: string } = { emulator, database: DATABASE },
) {
    const sent: string[] = []
    const port = createRealDataApiDb({
        ...EMULATED_ARNS,
        // What drivers learn is kept by database and secret: one of its own, so this starts with nothing.
        secretArn: randomUUID(),
        database: on.database,
        client: {
            async send(command: RdsDataCommand) {
                const statement =
                    command instanceof ExecuteStatementCommand
                        ? command.input.sql!
                        : command.constructor.name.replace('TransactionCommand', '')
                sent.push(statement)
                await before(statement)
                return on.emulator.send(command)
            },
        },
    })
    return { db: port.getDb(), port, sent }
}

const IN_ONE_CALL = 'public.sssb_describe(CAST('
const describes = (sent: readonly string[]) => sent.filter((statement) => statement.includes('sssb_describe'))
const inOneCall = (sent: readonly string[]) => sent.filter((statement) => statement.includes(IN_ONE_CALL))
const verbs = (sent: readonly string[]) => sent.map((statement) => statement.trim().split(/\s/)[0])
const reasonOf = (work: Promise<unknown>): Promise<string> =>
    work.then(
        () => 'ran',
        (error: unknown) => (error as Error).message,
    )

const tableExists = async (name: string) =>
    (await sql<{ found: boolean }>`select to_regclass(${name}) is not null as found`.execute(viaPg.getDb())).rows[0]!
        .found

const readTenant = (on: Kysely<DB>, slug = 'none') =>
    on.selectFrom('tenants').select('id').where('slug', '=', slug).execute()

describe('public.sssb_describe', () => {
    const ask = async (statement: string, db: Kysely<DB> = viaPg.getDb()) => {
        const { rows } = await sql<{ types: string[] }>`select public.sssb_describe(${statement}) as types`.execute(db)
        return rows[0]!.types
    }

    test('names each type without its length, a domain by the type under it, and leaves nothing prepared', async () => {
        await sql`create domain describe_code as char(3)`.execute(viaPg.getDb())
        await viaPg
            .getDb()
            .connection()
            .execute(async (db) => {
                const statement =
                    'select $1::uuid, $2::describe_code, $3::numeric(10,2), $4::bit(4), $5 from tenants where slug = $6'
                expect(await ask(statement, db)).toEqual(['uuid', 'bpchar', 'numeric', '"bit"', 'text', 'text'])
                expect((await sql`select name from pg_prepared_statements`.execute(db)).rows).toEqual([])
            })
    })

    test('refuses a text with a semicolon, and what follows the semicolon does not run', async () => {
        const refusal = /takes one statement with no semicolon/
        expect(await reasonOf(ask('select $1::int; create table describe_stacked (i int)'))).toMatch(refusal)
        expect(await tableExists('describe_stacked')).toBe(false)
        expect(await reasonOf(ask("select $1 || ';'"))).toMatch(refusal)
        // The control: PL/pgSQL's EXECUTE does run the second statement, so the refusal is what stopped it.
        await sql
            .raw(
                `do $$ begin execute 'prepare describe_control as select $1::int; create table describe_ran (i int)'; end $$`,
            )
            .execute(viaPg.getDb())
        expect(await tableExists('describe_ran')).toBe(true)
    })

    test('runs as its caller with no settings of its own, and app_user may call it', async () => {
        const { rows } = await sql`
            select prosecdef as definer, proconfig as settings,
                has_function_privilege('app_user', oid, 'execute') as app_user
            from pg_proc where proname = 'sssb_describe'`.execute(viaPg.getDb())
        expect(rows).toEqual([{ definer: false, settings: null, app_user: true }])
        const asked = await viaPg.withTenant('00000000-0000-0000-0000-000000000000', async (trx) => {
            const role = await sql<{ role: string }>`select current_user as role`.execute(trx)
            return [role.rows[0]!.role, ...(await ask('select 1 from dockets where org_id = $1', trx))]
        })
        expect(asked).toEqual(['app_user', 'uuid'])
    })
})

describe('a role that may not call the function', () => {
    test('one with no USAGE on schema public is asked about in the three calls', async () => {
        const superuser = viaPg.getDb()
        const role = `sssb_no_public_${randomUUID().slice(0, 8)}`
        await sql`create role ${sql.id(role)} nologin`.execute(superuser)
        try {
            // PUBLIC's USAGE is every role's: this one is without it only once that is gone.
            await sql`revoke usage on schema public from public`.execute(superuser)
            await sql`grant usage on schema public to app_user`.execute(superuser)
            const asRole = (db: Kysely<DB>, n: number) =>
                reasonOf(
                    db.transaction().execute(async (trx) => {
                        await sql`set local role ${sql.id(role)}`.execute(trx)
                        return sql`select ${sql.lit(n)} where ${'a'} = 'a'`.execute(trx)
                    }),
                )
            const fresh = driver()
            expect(await asRole(fresh.db, 1)).toBe('ran')
            expect(inOneCall(fresh.sent)).toEqual([])
            // Where the login has called it, one transaction is lost to finding out, and no more.
            const asLogin = driver()
            await readTenant(asLogin.db)
            expect(await asRole(asLogin.db, 2)).toMatch(/permission denied for schema public/)
            expect(await asRole(asLogin.db, 3)).toBe('ran')
            // Nor later, whatever a role that may call it was answered in between.
            for (const n of [4, 6, 8]) {
                vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 })
                await asLogin.port.withTenant(NOBODY, (trx) =>
                    sql`select ${sql.lit(n)} where ${'a'} = 'a'`.execute(trx),
                )
                expect(await asRole(asLogin.db, n + 1)).toBe('ran')
            }
            // Another schema's name that begins with this one's is not this one.
            const archive = driver()
            await sql`create schema public_archive`.execute(superuser)
            await readTenant(archive.db)
            expect(
                await reasonOf(
                    archive.port.withTenant(NOBODY, (trx) =>
                        sql`select * from public_archive.gone where ${'a'} = 'a'`.execute(trx),
                    ),
                ),
            ).toMatch(/permission denied for schema public_archive/)
            const from = archive.sent.length
            await archive.port.withTenant(NOBODY, (trx) => sql`select 10 where ${'a'} = 'a'`.execute(trx))
            expect(inOneCall(archive.sent.slice(from))).toHaveLength(1)
        } finally {
            vi.useRealTimers()
            await sql`drop schema if exists public_archive`.execute(superuser)
            await sql`grant usage on schema public to public`.execute(superuser)
            await sql`drop role ${sql.id(role)}`.execute(superuser)
        }
    })

    const NOBODY = '00000000-0000-0000-0000-000000000000'
    const readDockets = (port: DbPort) =>
        port.withTenant(NOBODY, (trx) => sql`select id from dockets where org_id = ${NOBODY}`.execute(trx))

    test('app_user keeps it when PUBLIC loses it, and is asked about in the three calls when it does not', async () => {
        const superuser = viaPg.getDb()
        try {
            await sql`revoke execute on function public.sssb_describe(text) from public`.execute(superuser)
            const granted = driver()
            await readDockets(granted.port)
            expect(inOneCall(granted.sent)).toHaveLength(1)

            await sql`revoke execute on function public.sssb_describe(text) from app_user`.execute(superuser)
            const refused = driver()
            expect((await readDockets(refused.port)).rows).toEqual([])
            expect(inOneCall(refused.sent)).toEqual([])
            // The login may still call it, and says so before each transaction: one is lost to finding out, and no more.
            const asLogin = driver()
            await readTenant(asLogin.db)
            const inTenant = () => reasonOf(readDockets(asLogin.port))
            expect(await inTenant()).toMatch(/permission denied for function sssb_describe/)
            await asLogin.db.selectFrom('tenants').select('name').where('slug', '=', 'none').execute()
            expect(inOneCall(asLogin.sent)).toHaveLength(3)
            expect(await inTenant()).toBe('ran')
            // Once the refusal is old it is asked about again, as app_user: nothing is lost if it still stands, and the
            // function is used again if it was granted since.
            const minutesLater = (minutes: number) =>
                vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })
            minutesLater(6)
            await readTenant(asLogin.db)
            const another = (n: number) =>
                reasonOf(
                    asLogin.port.withTenant(NOBODY, (trx) => sql`select ${sql.lit(n)} where ${'a'} = 'a'`.execute(trx)),
                )
            expect(await another(1)).toBe('ran')
            await sql`grant execute on function public.sssb_describe(text) to app_user`.execute(superuser)
            minutesLater(6)
            const from = asLogin.sent.length
            expect(await another(2)).toBe('ran')
            expect(inOneCall(asLogin.sent.slice(from))).toHaveLength(1)
        } finally {
            vi.useRealTimers()
            await sql`grant execute on function public.sssb_describe(text) to public, app_user`.execute(superuser)
        }
    })
})

describe('what the dialect asks', () => {
    test('one call for a new statement, outside a transaction and inside one, and none the second time', async () => {
        const { db, sent } = driver()
        await readTenant(db)
        expect(sent.map((statement) => statement.includes(IN_ONE_CALL))).toEqual([true, false])
        await readTenant(db)
        expect(sent).toHaveLength(3)

        const inside = () =>
            db
                .transaction()
                .execute((trx) => trx.selectFrom('tenants').select('name').where('slug', '=', 'none').execute())
        const from = sent.length
        await inside()
        expect(verbs(sent.slice(from))).toEqual(['Begin', 'SELECT', 'select', 'Commit'])
        expect(sent[from + 1]).toContain(IN_ONE_CALL)
        await inside()
        expect(describes(sent)).toHaveLength(2)
    })

    test('a read-only transaction may ask', async () => {
        const { db, sent } = driver()
        await db
            .transaction()
            .setAccessMode('read only')
            .execute((trx) => readTenant(trx))
        expect(inOneCall(sent)).toHaveLength(1)
    })

    test('a statement holding a semicolon is asked about in the three calls, and never sent to the function', async () => {
        const { db, sent } = driver()
        const { rows } = await sql`select ${'a'} || ';' as s`.execute(db)
        expect(rows).toEqual([{ s: 'a;' }])
        expect(verbs(sent)).toEqual(['Begin', 'PREPARE', 'SELECT', 'DEALLOCATE', 'Rollback', 'select'])
        const from = sent.length
        const inside = await db.transaction().execute((trx) => sql`select ${'b'} || ';' || ';' as s`.execute(trx))
        expect(inside.rows).toEqual([{ s: 'b;;' }])
        expect(verbs(sent.slice(from))).toEqual(['Begin', 'PREPARE', 'SELECT', 'DEALLOCATE', 'select', 'Commit'])
        expect(inOneCall(sent)).toEqual([])
    })

    test('a statement Postgres cannot prepare aborts its transaction, with the error it gives on pg', async () => {
        for (const on of [driver().db, viaPg.getDb()]) {
            let seen: unknown
            const outcome = await on
                .transaction()
                .execute(async (trx) => {
                    await sql`select 1 from no_such_table where id = ${1}`.execute(trx).catch((error: unknown) => {
                        seen = error
                    })
                })
                .catch((error: unknown) => error)
            expect(seen).toMatchObject({ code: '42P01' })
            expect((seen as Error).message).toContain('relation "no_such_table" does not exist')
            expect(outcome).toBeInstanceOf(AbortedTransactionError)
        }
    })

    test('a database without the function is asked in the three calls, and in one once a migration has made it', async () => {
        const bare = new RdsDataEmulator(server.urlFor(UNMIGRATED))
        const on = { emulator: bare, database: UNMIGRATED }
        try {
            const first = driver(undefined, on)
            expect((await sql`select ${1} + 1 as n`.execute(first.db)).rows).toEqual([{ n: 2 }])
            // The function is not there, so the three calls, in a transaction of their own.
            expect(verbs(first.sent)).toEqual([
                'SELECT',
                'Begin',
                'PREPARE',
                'SELECT',
                'DEALLOCATE',
                'Rollback',
                'select',
            ])

            const { db, sent } = driver(undefined, on)
            const inside = await db.transaction().execute((trx) => sql`select ${1} + 2 as n`.execute(trx))
            expect(inside.rows).toEqual([{ n: 3 }])
            // Whether it is there is asked before it is called, since a call to nothing would abort the transaction.
            expect(verbs(sent)).toEqual(['Begin', 'SELECT', 'PREPARE', 'SELECT', 'DEALLOCATE', 'select', 'Commit'])
            expect(inOneCall(sent)).toEqual([])

            await db.transaction().execute((trx) => up(trx as unknown as Kysely<unknown>))
            let from = sent.length
            await sql`select ${1} + 3 as n`.execute(db)
            expect(verbs(sent.slice(from))).toEqual(['SELECT', 'select'])

            // Dropped under a driver that has used it: the next statement finds out, and still runs.
            await down(first.db as unknown as Kysely<unknown>)
            from = sent.length
            expect((await sql`select ${1} + 4 as n`.execute(db)).rows).toEqual([{ n: 5 }])
            expect(sent.slice(from)).toHaveLength(7)
        } finally {
            await bare.close()
        }
    })
})

describe('sharing a describe in flight', () => {
    test('statements sent at once outside a transaction share one', async () => {
        const { db, sent } = driver()
        await Promise.all(['a', 'b', 'c', 'd'].map((slug) => readTenant(db, slug)))
        expect(describes(sent)).toHaveLength(1)
        expect(sent).toHaveLength(5)
    })

    test('a failure is not shared: whoever waited on it asks for itself', async () => {
        let failed = false
        const { db, sent } = driver((statement) => {
            if (failed || !statement.includes(IN_ONE_CALL)) return
            failed = true
            throw new Error('the connection was dropped')
        })
        const outcomes = await Promise.all([1, 2, 3].map(() => reasonOf(readTenant(db))))
        expect(outcomes).toEqual(['the connection was dropped', 'ran', 'ran'])
        expect(describes(sent)).toHaveLength(3)
    })

    test('a transaction asks for itself, whatever is in flight outside it', async () => {
        let letGo = () => {}
        const until = new Promise<void>((resolve) => (letGo = resolve))
        let first = true
        const { db, sent } = driver(async (statement) => {
            if (!first || !statement.includes(IN_ONE_CALL)) return
            first = false
            await until
        })
        const waiting = readTenant(db)
        await db.transaction().execute((trx) => readTenant(trx))
        expect(inOneCall(sent)).toHaveLength(2)
        letGo()
        await waiting
    })

    test('a transaction holding a lock is not left waiting on a describe that waits for that lock', async () => {
        await sql`create table describe_locked (v date)`.execute(viaPg.getDb())
        const { db, sent } = driver()
        const write = (on: Kysely<DB>) => sql`insert into describe_locked values (${'2026-11-16'})`.execute(on)
        let blocked: Promise<unknown> | undefined
        await db.transaction().execute(async (trx) => {
            await sql`lock table describe_locked in access exclusive mode`.execute(trx)
            blocked = write(db)
            await expect.poll(() => describes(sent).length).toBeGreaterThan(0)
            await write(trx)
        })
        await blocked
        const { rows } = await sql`select count(*)::int as n from describe_locked`.execute(viaPg.getDb())
        expect(rows).toEqual([{ n: 2 }])
    }, 20_000)
})

describe('a transaction that changes the schema keeps to itself', () => {
    const write = (on: Kysely<DB>, k: string) =>
        sql`insert into describe_retyped (k, v) values (${k}, ${'2026-11-16T15:30:00Z'})`.execute(on)
    const retype = (on: Kysely<DB>) => sql`alter table describe_retyped alter column v type timestamptz`.execute(on)
    const stored = async () => {
        const { rows } = await sql<{ k: string; v: string }>`
            select k, to_char(v::timestamptz at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as v from describe_retyped`.execute(
            viaPg.getDb(),
        )
        return Object.fromEntries(rows.map(({ k, v }) => [k, v]))
    }
    const dayColumn = async () => {
        await sql`drop table if exists describe_retyped`.execute(viaPg.getDb())
        await sql`create table describe_retyped (k text primary key, v date)`.execute(viaPg.getDb())
    }

    test('it asks again about a column it has retyped, though the driver remembers the old type', async () => {
        await dayColumn()
        const { db } = driver()
        await write(db, 'before')
        await db.transaction().execute(async (trx) => {
            await retype(trx)
            await write(trx, 'after')
        })
        // Midnight, if the remembered `date` had been used.
        expect(await stored()).toMatchObject({ after: '2026-11-16 15:30' })
    })

    test('what it learned goes with it when it rolls back', async () => {
        await dayColumn()
        const { db, sent } = driver()
        const undone = db.transaction().execute(async (trx) => {
            await retype(trx)
            await write(trx, 'undone')
            throw new Error('undo')
        })
        expect(await reasonOf(undone)).toBe('undo')
        const from = sent.length
        await write(db, 'after')
        expect(describes(sent.slice(from))).toHaveLength(1)
        expect(Object.keys(await stored())).toEqual(['after'])
    })

    test('it forgets again at each change, one it takes back included', async () => {
        await dayColumn()
        const { db, sent } = driver()
        await db.transaction().execute(async (trx) => {
            await sql`savepoint before_change`.execute(trx)
            await retype(trx)
            await write(trx, 'retyped')
            await write(trx, 'retyped too')
            await sql`rollback to savepoint before_change`.execute(trx)
            await write(trx, 'a date again')
        })
        // Three calls each time it had to ask: once for the two writes after the change, once after it was taken back.
        expect(describes(sent)).toHaveLength(6)
        expect(Object.keys(await stored())).toEqual(['a date again'])
    })

    test('once it commits, the driver forgets the types it remembered from before', async () => {
        await dayColumn()
        const { db } = driver()
        await write(db, 'before')
        await db.transaction().execute((trx) => retype(trx))
        await write(db, 'after')
        expect(await stored()).toMatchObject({ after: '2026-11-16 15:30' })
    })

    test('the next transaction on its connection starts with nothing of its own', async () => {
        await dayColumn()
        await driver()
            .db.connection()
            .execute(async (db) => {
                const undone = db.transaction().execute(async (trx) => {
                    await retype(trx)
                    await write(trx, 'undone')
                    throw new Error('undo')
                })
                expect(await reasonOf(undone)).toBe('undo')
                await sql`alter table describe_retyped alter column v type text`.execute(viaPg.getDb())
                await db.transaction().execute((trx) => write(trx, 'as text'))
            })
        const { rows } = await sql`select v from describe_retyped`.execute(viaPg.getDb())
        expect(rows).toEqual([{ v: '2026-11-16T15:30:00Z' }])
    })

    test('a transaction that sets its own search_path does too: the same text names other tables there', async () => {
        // A day there, an instant here: the day's type would store midnight here.
        await dayColumn()
        await retype(viaPg.getDb())
        await sql`create schema if not exists describe_path`.execute(viaPg.getDb())
        await sql`create table describe_path.describe_retyped (k text primary key, v date)`.execute(viaPg.getDb())
        for (const [k, path] of [
            ['set', sql`set local search_path = describe_path, public`],
            ['set_config', sql`select set_config('search_path', 'describe_path, public', true)`],
        ] as const) {
            const { db } = driver()
            await db.transaction().execute(async (trx) => {
                await path.execute(trx)
                await write(trx, k)
            })
            await write(db, k)
        }
        expect(await stored()).toEqual({ set: '2026-11-16 15:30', set_config: '2026-11-16 15:30' })
        const there = await sql`select k, v from describe_path.describe_retyped order by k`.execute(viaPg.getDb())
        expect(there.rows).toEqual([
            { k: 'set', v: '2026-11-16' },
            { k: 'set_config', v: '2026-11-16' },
        ])
    })

    test('the migrator does so from its first statement', async () => {
        const { port, db, sent } = driver()
        await readTenant(db)
        const from = sent.length
        await port.migrateToLatest()
        expect(inOneCall(sent.slice(from))).toEqual([])
        expect(verbs(sent.slice(from))).toContain('PREPARE')
    })
})

describe('a statement that casts its own parameters', () => {
    test('is typed as Postgres types it, for every type name the dialect reads', async () => {
        for (const name of BUILT_IN_CASTS) {
            for (const written of [name, `${name.toUpperCase()} []`]) {
                const statement = `select $1::${written}, cast($2 as ${written})`
                const { rows } = await sql<{ types: string[] }>`
                    select public.sssb_describe(${statement}) as types`.execute(viaPg.getDb())
                expect(statedTypes(statement, 2), written).toEqual(rows[0]!.types)
            }
        }
    })

    test('reads as on pg, asking nothing where the casts say it all and asking where they do not', async () => {
        await sql`create schema describe_other`.execute(viaPg.getDb())
        await sql`create domain describe_other.text as varchar(3)`.execute(viaPg.getDb())
        await sql`create domain "describe Mixed" as int4 check (value > 0)`.execute(viaPg.getDb())
        const id = '6f1f4f6e-6b1a-4c1e-9d4b-3a1f2c3d4e5f'
        const cases: [string, RawBuilder<unknown>, number][] = [
            ['a chain is typed by its first cast', sql`select ${id}::text::uuid as v`, 0],
            ['cast()', sql`select cast(${id} as uuid) as v, CAST ( ${'7'} AS int4 ) as w`, 0],
            ['a length is the cast’s', sql`select ${'12.345'}::numeric(10,2) as v, ${'abcdef'}::varchar(3) as w`, 0],
            ['arrays', sql`select ${['a', null, 'b,c']}::text[] as v, ${[id]}::uuid[] as w`, 0],
            ['an instant', sql`select ${new Date('2026-11-16T23:04:05.678Z')}::timestamptz as v`, 0],
            ['json', sql`select ${JSON.stringify({ a: [1, null] })}::jsonb as v`, 0],
            ['bytes', sql`select ${Buffer.from([0, 255])}::bytea as v`, 0],
            ['a null', sql`select ${null}::uuid as v`, 0],
            ['numbers', sql`select ${'9007199254740993'}::bigint as v, ${1.5}::float8 as w`, 0],
            ['one that is not cast', sql`select ${'a'}::text as v where ${'b'} = 'b'`, 1],
            ['a quoted name', sql`select ${id}::"uuid" as v`, 1],
            ['a schema’s name', sql`select ${id}::pg_catalog.uuid as v`, 1],
            ['a domain called text in a schema', sql`select ${'abc'}::describe_other.text as v`, 1],
            ['a domain', sql`select ${3}::"describe Mixed" as v`, 1],
            ['a type of two words', sql`select ${1.5}::double precision as v`, 1],
        ]
        const { db, sent } = driver()
        await sql`select 1`.execute(db)
        for (const [label, query, asked] of cases) {
            const from = sent.length
            const { rows } = await query.execute(db)
            expect(describes(sent.slice(from)), label).toHaveLength(asked)
            expect(rows, label).toEqual((await query.execute(viaPg.getDb())).rows)
        }
    })

    test('a wrong cast fails on both transports, inside a transaction and outside one', async () => {
        for (const on of [driver().db, viaPg.getDb()]) {
            const wrong = (db: Kysely<DB>) => sql`select 1 from tenants where id = ${'x'}::text`.execute(db)
            expect(await reasonOf(wrong(on))).toMatch(/operator does not exist: uuid = text/)
            expect(await reasonOf(on.transaction().execute(wrong))).toMatch(/operator does not exist: uuid = text/)
            const unread = sql`select ${'not a uuid'}::uuid`.execute(on)
            expect(await reasonOf(unread)).toMatch(/invalid input syntax for type uuid/)
        }
    })
})
