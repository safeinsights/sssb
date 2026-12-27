// A SPIKE (safeinsights/sssb#1238): can one database function call describe AND run a tenant read on the RDS Data
// API? It answers the issue's four questions and its two open ones; the answer is recorded in
// docs/decisions/2026-12-27-describing-tenant-read-spike.md. The function below is a PROTOTYPE, created by this test
// in a database of its own: no migration ships it, and nothing in the kit calls it.
import { writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { ExecuteStatementCommand, type Field } from '@aws-sdk/client-rds-data'
import { CompiledQuery, sql, type Kysely } from 'kysely'
import { types } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { DB } from '../../db/schema'
import type { DbPort } from '../../ports/db'
import { EMULATED_ARNS } from './contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'
import { createRealDataApiDb } from './db-data-api'
import { toSqlParameter } from './rds-data-codec'
import { RdsDataEmulator } from './rds-data-emulator'

const DATABASE = 'sssb_describing_read_spike'
/** Where the measurements go, as JSON, when set (the decision record quotes them). */
const OUT = process.env['SSSB_SPIKE_OUT']
const measured: Record<string, unknown> = {}
const record = (key: string, value: unknown) => {
    measured[key] = value
    console.log(`SPIKE ${key}:`, JSON.stringify(value))
}
/** Timing runs per case; the timing test runs only when SSSB_SPIKE_TIMINGS is set (it takes a minute or more). */
const TIMING_RUNS = Number(process.env['SSSB_SPIKE_TIMINGS'] || 0)

/**
 * The prototype. Invoker (never SECURITY DEFINER), VOLATILE (PREPARE is refused in a STABLE function), its settings
 * `role = app_user` and `app.current_tenant = ''`, which Postgres restores when the call ends. Its body:
 *
 * 1. makes the rest of the transaction read-only, first, before anything the caller's text runs;
 * 2. refuses a text with a semicolon, since PL/pgSQL's EXECUTE runs every statement in its string;
 * 3. sets the tenant, transaction-locally (restored at exit by the setting above);
 * 4. PREPAREs the caller's text to learn its result types (and so its column count), then DEALLOCATEs it;
 * 5. PREPAREs a wrapper that returns each row as an array of each value's text OUTPUT form by position (`format('%s')`,
 *    which calls the type's output function, as the wire protocol does; `::text` does not for bool, inet, char(n)),
 *    with the column names (as `row_to_json` keeps them, duplicates included) on the first row;
 * 6. returns a header row (parameter types, domains walked to their base as the dialect's describe does; result type
 *    OIDs) and then the rows, running the wrapper with each parameter (sent as text in a jsonb array) quoted as a
 *    literal into EXECUTE's argument list and cast to its type, since EXECUTE takes no USING parameters;
 * 7. DEALLOCATEs the wrapper, and on any error DEALLOCATEs whatever it prepared before re-raising, because a prepared
 *    statement is session state that no rollback removes.
 *
 * The SQL text is the app's own code, as trusted as a `withTenant` callback (#1233's trust model); values arrive only
 * as bound parameters. `{{HANDLER}}` and `{{READ_ONLY}}` are cut out by the negative controls.
 */
const READ_FUNCTION = (name: string, { handler = true, readOnly = true } = {}) => `
CREATE FUNCTION ${name}(p_tenant uuid, p_sql text, p_params jsonb)
RETURNS TABLE(head jsonb, cells jsonb)
LANGUAGE plpgsql VOLATILE
SET role = app_user
SET app.current_tenant = ''
AS $f$
DECLARE
    v_id text := pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
    v_inner text := 'sssb_ri_' || v_id;
    v_outer text := 'sssb_ro_' || v_id;
    v_result oid[];
    v_params text[];
    v_n int;
    v_cols text;
    v_aliases text;
    v_args text;
BEGIN
    ${readOnly ? "PERFORM pg_catalog.set_config('transaction_read_only', 'on', true);" : ''}
    IF pg_catalog.strpos(p_sql, ';') > 0 THEN
        RAISE EXCEPTION 'a tenant read is one statement with no semicolon' USING ERRCODE = '42601';
    END IF;
    PERFORM pg_catalog.set_config('app.current_tenant', COALESCE(p_tenant::text, ''), true);
    ${handler ? 'BEGIN' : ''}
        EXECUTE pg_catalog.format('PREPARE %I AS %s', v_inner, p_sql);
        SELECT s.result_types::oid[] INTO v_result FROM pg_catalog.pg_prepared_statements s WHERE s.name = v_inner;
        EXECUTE pg_catalog.format('DEALLOCATE %I', v_inner);
        v_n := COALESCE(pg_catalog.array_length(v_result, 1), 0);
        IF v_n = 0 THEN
            RAISE EXCEPTION 'a tenant read returns rows' USING ERRCODE = '42601';
        END IF;
        SELECT pg_catalog.string_agg(pg_catalog.format(
                   'CASE WHEN pg_catalog.num_nulls(q.c%s) = 0 THEN pg_catalog.format(''%%s'', q.c%s) END', i, i), ', ' ORDER BY i),
               pg_catalog.string_agg('c' || i, ', ' ORDER BY i)
          INTO v_cols, v_aliases FROM pg_catalog.generate_series(1, v_n) AS i;
        EXECUTE pg_catalog.format(
            'PREPARE %I AS SELECT CASE WHEN pg_catalog.row_number() OVER () = 1 THEN '
            '(SELECT pg_catalog.jsonb_agg(k) FROM pg_catalog.json_object_keys(pg_catalog.row_to_json(o)) AS k) END, '
            'pg_catalog.to_jsonb(ARRAY[%s]::text[]) FROM (%s) AS o CROSS JOIN LATERAL (SELECT o.*) AS q(%s)',
            v_outer, v_cols, p_sql, v_aliases);
        WITH RECURSIVE params AS (
            SELECT u.i, u.t::oid AS oid FROM pg_catalog.pg_prepared_statements p,
                pg_catalog.unnest(p.parameter_types) WITH ORDINALITY AS u(t, i) WHERE p.name = v_outer
        ), walk AS (
            SELECT i, oid FROM params
            UNION ALL
            SELECT w.i, ty.typbasetype FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid = w.oid WHERE ty.typtype = 'd'
        )
        SELECT COALESCE(pg_catalog.array_agg(pg_catalog.format_type(w.oid, -1) ORDER BY w.i), '{}')
          INTO v_params FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid = w.oid WHERE ty.typtype <> 'd';
        IF pg_catalog.jsonb_array_length(p_params) <> COALESCE(pg_catalog.array_length(v_params, 1), 0) THEN
            RAISE EXCEPTION 'the read takes % parameters, and was sent %',
                COALESCE(pg_catalog.array_length(v_params, 1), 0), pg_catalog.jsonb_array_length(p_params)
                USING ERRCODE = '08P01';
        END IF;
        -- EXECUTE of a prepared statement is a utility command, which takes no USING parameters: each value goes into
        -- its argument list as a quoted literal (format's %L, quote_nullable), cast to its type. Only into the
        -- arguments: the statement itself was prepared from the caller's text with its $n untouched.
        SELECT pg_catalog.string_agg(pg_catalog.format('%L::%s', p_params->>(u.i::int - 1), u.t), ', ' ORDER BY u.i)
          INTO v_args FROM pg_catalog.unnest(v_params) WITH ORDINALITY AS u(t, i);
        RETURN QUERY SELECT pg_catalog.jsonb_build_object('parameterTypes', pg_catalog.to_jsonb(v_params),
                                                          'resultTypes', pg_catalog.to_jsonb(v_result)), NULL::jsonb;
        IF v_args IS NULL THEN
            RETURN QUERY EXECUTE pg_catalog.format('EXECUTE %I', v_outer);
        ELSE
            RETURN QUERY EXECUTE pg_catalog.format('EXECUTE %I(%s)', v_outer, v_args);
        END IF;
        EXECUTE pg_catalog.format('DEALLOCATE %I', v_outer);
    ${
        handler
            ? `EXCEPTION WHEN OTHERS THEN
        IF EXISTS (SELECT FROM pg_catalog.pg_prepared_statements WHERE name = v_inner) THEN
            EXECUTE pg_catalog.format('DEALLOCATE %I', v_inner);
        END IF;
        IF EXISTS (SELECT FROM pg_catalog.pg_prepared_statements WHERE name = v_outer) THEN
            EXECUTE pg_catalog.format('DEALLOCATE %I', v_outer);
        END IF;
        RAISE;
    END;`
            : ''
    }
END $f$`

const FN = 'sssb_spike_read'
const FN_NO_HANDLER = 'sssb_spike_read_no_handler'
const FN_NO_READ_ONLY = 'sssb_spike_read_no_read_only'
/** The study's non-describing prototype, for the timing comparison: no PREPARE, the caller casts its parameters. */
const FN_PLAIN = 'sssb_spike_read_plain'

let server: ContractServer
let pgPort: DbPort
let su: Kysely<DB>
const tenants: { id: string; orgs: string[] }[] = []

beforeAll(async () => {
    server = await startContractServer('sssb-describing-read-spike')
    await server.recreateDatabase(DATABASE)
    pgPort = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await pgPort.migrateToLatest()
    su = pgPort.getDb()
    for (const t of [0, 1]) {
        const tenant = await su
            .insertInto('tenants')
            .values({ slug: `spike${t}`, name: `Spike ${t}` })
            .returning('id')
            .executeTakeFirstOrThrow()
        const orgs: string[] = []
        for (const o of [0, 1]) {
            const org = await su
                .insertInto('organizations')
                .values({ tenant_id: tenant.id, slug: `o${o}`, name: `Org ${o}` } as never)
                .returning('id')
                .executeTakeFirstOrThrow()
            orgs.push(org.id)
        }
        tenants.push({ id: tenant.id, orgs })
        await sql`INSERT INTO dockets (tenant_id, org_id, label, body, created_by_user_id, created_at)
            SELECT ${tenant.id}::uuid, (ARRAY[${orgs[0]}::uuid, ${orgs[1]}::uuid])[1 + g % 2], 'label ' || g,
                'body ' || g, 'user_' || (g % 5), now() - (g || ' seconds')::interval
            FROM generate_series(1, ${t === 0 ? 300 : 500}) g`.execute(su)
    }
    await sql.raw(READ_FUNCTION(FN)).execute(su)
    await sql.raw(READ_FUNCTION(FN_NO_HANDLER, { handler: false })).execute(su)
    await sql.raw(READ_FUNCTION(FN_NO_READ_ONLY, { readOnly: false })).execute(su)
    await sql
        .raw(
            `CREATE FUNCTION ${FN_PLAIN}(p_tenant uuid, p_sql text, p_params jsonb)
            RETURNS SETOF jsonb LANGUAGE plpgsql VOLATILE SET role = app_user SET app.current_tenant = '' AS $f$
            BEGIN
                PERFORM pg_catalog.set_config('transaction_read_only', 'on', true);
                PERFORM pg_catalog.set_config('app.current_tenant', COALESCE(p_tenant::text, ''), true);
                RETURN QUERY EXECUTE pg_catalog.format('SELECT pg_catalog.to_jsonb(q) FROM (%s) q', p_sql) USING p_params;
            END $f$`,
        )
        .execute(su)
    for (const name of [FN, FN_NO_HANDLER, FN_NO_READ_ONLY, FN_PLAIN]) {
        await sql.raw(`REVOKE EXECUTE ON FUNCTION ${name}(uuid, text, jsonb) FROM PUBLIC`).execute(su)
    }
    // For the write controls: a function that writes, a sequence app_user may advance.
    await sql`CREATE TABLE spike_log (note text)`.execute(su)
    await sql`GRANT SELECT, INSERT ON spike_log TO app_user`.execute(su)
    await sql`CREATE FUNCTION spike_write() RETURNS int LANGUAGE sql VOLATILE AS $$ INSERT INTO spike_log VALUES ('written through the read path') RETURNING 1 $$`.execute(
        su,
    )
    await sql`CREATE SEQUENCE spike_seq`.execute(su)
    await sql`GRANT USAGE ON SEQUENCE spike_seq TO app_user`.execute(su)
}, 300_000)

afterAll(async () => {
    if (OUT) writeFileSync(OUT, JSON.stringify(measured, null, 1))
    await su?.destroy()
    await server?.stop()
})

// ---------------------------------------------------------------- the client half

/** The kit's `pg` parsers (./db.ts): node-postgres's, but a `date` stays the wire string. */
const DATE_OID = 1082
const DATE_ARRAY_OID = 1182
const TEXT_ARRAY_OID = 1009
const parserFor = (oid: number): ((value: string) => unknown) => {
    if (oid === DATE_OID) return (value) => value
    if (oid === DATE_ARRAY_OID)
        return types.getTypeParser(TEXT_ARRAY_OID as never, 'text') as (value: string) => unknown
    return types.getTypeParser(oid as never, 'text') as (value: string) => unknown
}

interface Described {
    parameterTypes: string[]
    resultTypes: number[]
    rows: Record<string, unknown>[]
    /** The raw text cells, by position, for the duplicate-name case. */
    cells: (string | null)[][]
    names: string[] | undefined
}

/** Decodes the function's answer: a header row, then rows of text by position, names on the first. */
function decode(records: { head: unknown; cells: unknown }[]): Described {
    const parse = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value)
    const header = parse(records[0]!.head) as { parameterTypes: string[]; resultTypes: number[] }
    const parsers = header.resultTypes.map(parserFor)
    let names: string[] | undefined
    const cells: (string | null)[][] = []
    const rows = records.slice(1).map((record, i) => {
        if (i === 0) names = parse(record.head) as string[]
        const values = parse(record.cells) as (string | null)[]
        cells.push(values)
        const row: Record<string, unknown> = {}
        values.forEach((value, n) => {
            row[names![n]!] = value === null ? null : parsers[n]!(value)
        })
        return row
    })
    return { ...header, rows, cells, names }
}

/** The parameters as the dialect serializes them (./rds-data-codec.ts), sent as one jsonb array of text. */
const paramsJson = (parameters: readonly unknown[]) =>
    JSON.stringify(
        parameters.map((value, i) => {
            const field = toSqlParameter(i + 1, value).value as Field
            return field.isNull ? null : (field.stringValue ?? null)
        }),
    )

const CALL = (fn: string) => `SELECT head, cells FROM ${fn}(CAST(:t AS uuid), CAST(:q AS text), CAST(:p AS jsonb))`

/** One Data API call through the emulator, as the dialect would make it: every parameter cast, so no describe. */
async function viaDataApi(
    emulator: RdsDataEmulator,
    tenant: string | null,
    text: string,
    parameters: readonly unknown[],
    fn = FN,
): Promise<Described> {
    const out = (await emulator.send(
        new ExecuteStatementCommand({
            ...EMULATED_ARNS,
            database: DATABASE,
            sql: CALL(fn),
            parameters: [
                { name: 't', value: tenant === null ? { isNull: true } : { stringValue: tenant } },
                { name: 'q', value: { stringValue: text } },
                { name: 'p', value: { stringValue: paramsJson(parameters) } },
            ],
            includeResultMetadata: true,
        }),
    )) as { records?: Field[][] }
    return decode((out.records ?? []).map(([head, cells]) => ({ head: head?.stringValue, cells: cells?.stringValue })))
}

/** The same call on the `pg` driver. */
async function viaPg(
    db: Kysely<DB>,
    tenant: string | null,
    text: string,
    parameters: readonly unknown[],
    fn = FN,
): Promise<Described> {
    const out = await db.executeQuery<{ head: unknown; cells: unknown }>(
        CompiledQuery.raw(`SELECT head, cells FROM ${fn}($1::uuid, $2::text, $3::jsonb)`, [
            tenant,
            text,
            paramsJson(parameters),
        ]),
    )
    return decode(out.rows)
}

/** What a session holds after a call: the questions "does anything survive". */
const STATE_SQL = `SELECT current_user::text AS who,
    COALESCE(current_setting('app.current_tenant', true), '<unset>') AS tenant,
    current_setting('transaction_read_only') AS read_only,
    (SELECT count(*) FROM pg_prepared_statements)::text AS prepared`

async function stateVia(emulator: RdsDataEmulator): Promise<string[]> {
    const out = (await emulator.send(
        new ExecuteStatementCommand({ ...EMULATED_ARNS, database: DATABASE, sql: STATE_SQL }),
    )) as { records?: Field[][] }
    return out.records![0]!.map((field) => field.stringValue ?? '')
}

const PAGE = `select "id", "label", "status", "created_at" from "dockets" where "org_id" = $1 and "created_at" < $2 order by "created_at" desc, "id" desc limit $3`
const PAGE_PARAMS = (org: string) => [org, new Date(Date.now() + 60_000), 21]

const settle = async (run: () => Promise<unknown>): Promise<string> => {
    try {
        await run()
        return ''
    } catch (error) {
        return (error as Error).message
    }
}

// ---------------------------------------------------------------- 1. does it work

describe('one call describes and runs a tenant read', () => {
    test('on the emulator: one call, the tenant page, foreign rows hidden, no tenant gives no rows', async () => {
        const [a, b] = [tenants[0]!, tenants[1]!]
        const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
        try {
            const own = await viaDataApi(emulator, a.id, PAGE, PAGE_PARAMS(a.orgs[0]!))
            expect(emulator.calls).toHaveLength(1)
            expect(own.parameterTypes).toEqual(['uuid', 'timestamp with time zone', 'bigint'])
            expect(own.rows).toHaveLength(21)
            const foreign = await viaDataApi(emulator, a.id, PAGE, PAGE_PARAMS(b.orgs[0]!))
            expect(foreign.rows).toHaveLength(0)
            const none = await viaDataApi(emulator, null, PAGE, PAGE_PARAMS(a.orgs[0]!))
            expect(none.rows).toHaveLength(0)
            // The same rows, decoded the same way, as today's withTenant on the pg driver.
            const today = await pgPort.withTenant(a.id, (trx) =>
                trx.executeQuery(CompiledQuery.raw(PAGE, PAGE_PARAMS(a.orgs[0]!))),
            )
            expect(own.rows).toEqual(today.rows)
            record('q1 emulator', {
                calls: 1,
                parameterTypes: own.parameterTypes,
                own: own.rows.length,
                foreign: foreign.rows.length,
                none: none.rows.length,
            })
        } finally {
            await emulator.close()
        }
    })

    test('on pg: the same rows as withTenant', async () => {
        const a = tenants[0]!
        const own = await viaPg(su, a.id, PAGE, PAGE_PARAMS(a.orgs[1]!))
        const today = await pgPort.withTenant(a.id, (trx) =>
            trx.executeQuery(CompiledQuery.raw(PAGE, PAGE_PARAMS(a.orgs[1]!))),
        )
        expect(own.rows).toHaveLength(21)
        expect(own.rows).toEqual(today.rows)
    })

    /** Values each way: sent as text and cast to the described type, returned as the output text and parsed by OID. */
    const BATTERY = `select $1::bigint as "big", $2 + 0::bigint as "inferred_big", $3::numeric as "num", $4::date as "day",
        $5::timestamptz as "at", $6::bytea as "bytes", true as "yes", '10.0.0.1'::inet as "inet",
        'ab'::char(4) as "padded", 'NaN'::float8 as "nan", '-Infinity'::float8 as "neg_inf",
        '{"a":1,"b":[2,3]}'::jsonb as "doc", $7::uuid as "id", ARRAY['x', NULL, 'q"uo,te'] as "texts",
        ARRAY[1,2,3] as "ints", '1 day 02:03:04'::interval as "span", NULL::text as "nothing",
        $8::text as "null_param", 1 as "dup", 2 as "dup"`
    const BATTERY_PARAMS = [
        9007199254740993n,
        9007199254740993n,
        '1.10',
        '2026-10-03',
        new Date('2026-10-02T19:02:03.123Z'),
        Buffer.from('dead', 'hex'),
        '6f1c1f55-6e3c-4a4e-9d5e-1c3a2a1b0c9d',
        null,
    ]

    test('the type battery matches the pg driver, value for value, on both transports', async () => {
        const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
        try {
            const a = tenants[0]!
            const dataApi = await viaDataApi(emulator, a.id, BATTERY, BATTERY_PARAMS)
            const pg = await viaPg(su, a.id, BATTERY, BATTERY_PARAMS)
            const direct = await su.executeQuery<Record<string, unknown>>(CompiledQuery.raw(BATTERY, BATTERY_PARAMS))
            // The pg driver's own row merges the two "dup" columns, as node-postgres always does; the function keeps both
            // by position, so a client decides (this one keeps the last, as node-postgres does).
            expect(dataApi.rows).toEqual(direct.rows)
            expect(pg.rows).toEqual(direct.rows)
            expect(dataApi.names!.filter((name) => name === 'dup')).toHaveLength(2)
            expect(dataApi.cells[0]!.slice(-2)).toEqual(['1', '2'])
            // ::text is not the output function for every type: these three differ, which is why the wrapper uses
            // format('%s').
            const casts = await su.executeQuery<{ b: string; i: string; c: string }>(
                CompiledQuery.raw(`select true::text as b, '10.0.0.1'::inet::text as i, 'ab'::char(4)::text as c`),
            )
            expect(casts.rows[0]).toEqual({ b: 'true', i: '10.0.0.1/32', c: 'ab' })
            record('q1 battery', { parameterTypes: dataApi.parameterTypes, row: dataApi.cells[0] })
        } finally {
            await emulator.close()
        }
    })
})

// ---------------------------------------------------------------- 3. does anything survive

describe('nothing survives the call', () => {
    test('on the emulator with no reset and one connection: after a success and after each kind of failure', async () => {
        const a = tenants[0]!
        const sticky = new RdsDataEmulator(server.urlFor(DATABASE), { resetConnections: false, maxConnections: 1 })
        try {
            const login = (await stateVia(sticky))[0]
            const clean = [login, '<unset>', 'off', '0']
            const seen: Record<string, string[]> = { before: await stateVia(sticky) }
            await viaDataApi(sticky, a.id, PAGE, PAGE_PARAMS(a.orgs[0]!))
            seen['after a success'] = await stateVia(sticky)
            const failures: Record<string, [string, readonly unknown[]]> = {
                'a runtime error after both PREPAREs': [`select 1 / $1::int as "x"`, [0]],
                'a PREPARE that fails': [`select nope from dockets`, []],
                'a semicolon': [`select 1 as "x"; select 2`, []],
                'the wrong number of parameters': [`select $1::int as "x"`, []],
            }
            const errors: Record<string, string> = {}
            for (const [name, [text, parameters]] of Object.entries(failures)) {
                errors[name] = await settle(() => viaDataApi(sticky, a.id, text, parameters))
                seen[`after ${name}`] = await stateVia(sticky)
            }
            record('q3 emulator, no reset', { seen, errors })
            for (const [when, state] of Object.entries(seen)) {
                // `tenant` is '' once a session has set it at all (ADR-0002's spike), else unset: both mean no tenant.
                expect({ when, state: [state[0], state[1] === '' ? '<unset>' : state[1], state[2], state[3]] }).toEqual(
                    {
                        when,
                        state: clean,
                    },
                )
            }
            for (const message of Object.values(errors)) expect(message).not.toBe('')
        } finally {
            await sticky.close()
        }
    })

    test('control: without the exception handler, a runtime error leaves the prepared wrapper on the connection', async () => {
        const a = tenants[0]!
        const sticky = new RdsDataEmulator(server.urlFor(DATABASE), { resetConnections: false, maxConnections: 1 })
        try {
            const error = await settle(() => viaDataApi(sticky, a.id, `select 1 / $1::int as "x"`, [0], FN_NO_HANDLER))
            expect(error).toMatch(/division by zero/)
            const state = await stateVia(sticky)
            expect(state[3]).toBe('1')
            // With the Data API's documented reset, the next call would not see it; this is what the handler is for.
            record('q3 control, no handler', { error, state })
        } finally {
            await sticky.close()
        }
    })

    test('on pg, one connection: the same', async () => {
        const a = tenants[0]!
        const out = await su.connection().execute(async (conn) => {
            const state = async () =>
                Object.values((await conn.executeQuery<Record<string, string>>(CompiledQuery.raw(STATE_SQL))).rows[0]!)
            const seen: Record<string, unknown[]> = {}
            await viaPg(conn, a.id, PAGE, PAGE_PARAMS(a.orgs[0]!))
            seen['success'] = await state()
            await settle(() => viaPg(conn, a.id, `select 1 / $1::int as "x"`, [0]))
            seen['runtime error'] = await state()
            return seen
        })
        record('q3 pg', out)
        for (const state of Object.values(out)) {
            expect(state[2]).toBe('off')
            expect(state[3]).toBe('0')
            expect(['', '<unset>']).toContain(state[1])
        }
    })
})

// ---------------------------------------------------------------- 4. the conditions #1233 carries

describe("#1233's conditions, under the describing form", () => {
    const writes: Record<string, string> = {
        'a function that writes': `select spike_write() as "w"`,
        nextval: `select nextval('spike_seq') as "n"`,
        'FOR UPDATE': `select "id" from "dockets" limit 1 for update`,
        'a modifying CTE': `with w as (insert into spike_log values ('cte') returning note) select note from w`,
        'turning read-only off': `select set_config('transaction_read_only', 'off', true) as "s"`,
        'an INSERT … RETURNING as the read': `insert into spike_log values ('direct') returning note`,
    }

    test('writes are refused, and the control without the read-only line lets the writing function through', async () => {
        const a = tenants[0]!
        const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
        try {
            const refused: Record<string, string> = {}
            for (const [name, text] of Object.entries(writes)) {
                refused[name] = await settle(() => viaDataApi(emulator, a.id, text, []))
            }
            record('q4 writes', refused)
            for (const message of Object.values(refused)) expect(message).not.toBe('')
            expect((await sql<{ n: string }>`select count(*) as n from spike_log`.execute(su)).rows[0]!.n).toBe('0')
            const control = await settle(() =>
                viaDataApi(emulator, a.id, writes['a function that writes']!, [], FN_NO_READ_ONLY),
            )
            expect(control).toBe('')
            expect((await sql<{ n: string }>`select count(*) as n from spike_log`.execute(su)).rows[0]!.n).toBe('1')
            await sql`DELETE FROM spike_log`.execute(su)
        } finally {
            await emulator.close()
        }
    })

    test('a stacked statement is refused and creates nothing', async () => {
        const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
        try {
            const error = await settle(() =>
                viaDataApi(emulator, tenants[0]!.id, `select 1 as "x"; create table spike_pwned(i int)`, []),
            )
            expect(error).toMatch(/semicolon/)
            const exists = await sql<{ t: string | null }>`select to_regclass('spike_pwned')::text as t`.execute(su)
            expect(exists.rows[0]!.t).toBeNull()
        } finally {
            await emulator.close()
        }
    })

    test('app_user, and so anything inside withTenant, cannot call it; nor can the read call it again', async () => {
        const a = tenants[0]!
        const insideWithTenant = await settle(() =>
            pgPort.withTenant(a.id, (trx) =>
                trx.executeQuery(
                    CompiledQuery.raw(`select * from ${FN}($1::uuid, $2::text, $3::jsonb)`, [
                        a.id,
                        'select 1 as "x"',
                        '[]',
                    ]),
                ),
            ),
        )
        expect(insideWithTenant).toMatch(/permission denied for function/)
        // The read runs as app_user, which holds no EXECUTE: recursion is refused, so names never nest.
        const recursive = await settle(() =>
            viaPg(su, a.id, `select * from ${FN}(null, 'select 1 as "x"', '[]'::jsonb)`, []),
        )
        expect(recursive).toMatch(/permission denied for function/)
    })

    test('called inside an open transaction of the login, it leaves the rest of that transaction read-only', async () => {
        // Why the dialect refuses the path while a transaction is open: the tenant is restored by the setting, but
        // transaction_read_only cannot be (it cannot be set locally in a function) and stays on until the commit.
        const a = tenants[0]!
        const out = await su.connection().execute(async (conn) => {
            await sql`BEGIN`.execute(conn)
            try {
                await viaPg(conn, a.id, PAGE, PAGE_PARAMS(a.orgs[0]!))
                const state = (await conn.executeQuery<Record<string, string>>(CompiledQuery.raw(STATE_SQL))).rows[0]!
                const write = await settle(() => sql`insert into spike_log values ('after')`.execute(conn))
                return { state, write }
            } finally {
                await sql`ROLLBACK`.execute(conn)
            }
        })
        record('q4 inside a transaction', out)
        expect(out.state['read_only']).toBe('on')
        expect(['', '<unset>']).toContain(out.state['tenant'])
        expect(out.write).toMatch(/read-only transaction/)
    })

    test('the RLS coverage check sees what it saw: a role-switching function app_user cannot execute', async () => {
        const rows = await sql<{
            name: string
            volatility: string
            config: string[]
            definer: boolean
            app_user: boolean
            public: boolean
        }>`
            select p.proname as name, p.provolatile::text as volatility, p.proconfig as config, p.prosecdef as definer,
                has_function_privilege('app_user', p.oid, 'EXECUTE') as app_user,
                exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) e
                        where e.grantee = 0 and e.privilege_type = 'EXECUTE') as public
            from pg_proc p where p.proname = ${FN}`.execute(su)
        record('q4 catalog row', rows.rows)
        expect(rows.rows).toEqual([
            {
                name: FN,
                volatility: 'v',
                config: ['role=app_user', 'app.current_tenant='],
                definer: false,
                app_user: false,
                public: false,
            },
        ])
    })
})

// ---------------------------------------------------------------- open question: naming under concurrency

test('calls at once, on one connection after another and on many, never collide or leave a statement', async () => {
    const a = tenants[0]!
    const many = new RdsDataEmulator(server.urlFor(DATABASE), { resetConnections: false, maxConnections: 4 })
    try {
        const results = await Promise.all(
            Array.from({ length: 32 }, (_, i) => viaDataApi(many, a.id, PAGE, PAGE_PARAMS(a.orgs[i % 2]!))),
        )
        expect(results.every((result) => result.rows.length === 21)).toBe(true)
        // Every connection the pool holds, read back: no prepared statement survives on any.
        const states = await Promise.all(Array.from({ length: 4 }, () => stateVia(many)))
        for (const state of states) expect(state[3]).toBe('0')
    } finally {
        await many.close()
    }
})

// ---------------------------------------------------------------- 2. what it costs

test('calls on the emulator: today’s dialect against the describing function, cold and warm', async () => {
    const a = tenants[0]!
    const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
    const port = createRealDataApiDb({ ...EMULATED_ARNS, database: DATABASE, client: emulator })
    try {
        const read = () =>
            port.withTenant(a.id, (trx) =>
                trx
                    .selectFrom('dockets')
                    .select(['id', 'label', 'status', 'created_at'])
                    .where('org_id', '=', a.orgs[0]!)
                    .where('created_at', '<', new Date(Date.now() + 60_000))
                    .orderBy('created_at', 'desc')
                    .orderBy('id', 'desc')
                    .limit(21)
                    .execute(),
            )
        let from = emulator.calls.length
        await read()
        const todayCold = emulator.calls.length - from
        from = emulator.calls.length
        await read()
        const todayWarm = emulator.calls.length - from
        from = emulator.calls.length
        await viaDataApi(emulator, a.id, PAGE, PAGE_PARAMS(a.orgs[0]!))
        const describing = emulator.calls.length - from
        record('q2 calls', { todayCold, todayWarm, describingColdOrWarm: describing })
        expect(describing).toBe(1)
        expect(todayCold).toBeGreaterThan(todayWarm)
    } finally {
        await port.getDb().destroy()
        await emulator.close()
    }
})

function stats(samples: number[]) {
    const s = [...samples].sort((x, y) => x - y)
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!
    return { n: s.length, p50: +q(0.5).toFixed(3), p90: +q(0.9).toFixed(3) }
}

test.skipIf(TIMING_RUNS === 0)(
    'pg p50: today’s withTenant read, BEGIN READ ONLY, the plain function and the describing one',
    async () => {
        const a = tenants[1]!
        const org = a.orgs[1]!
        const plainText = `select "id", "label", "status", "created_at" from "dockets" where "org_id" = ($1->>0)::uuid and "created_at" < ($1->>1)::timestamptz order by "created_at" desc, "id" desc limit ($1->>2)::bigint`
        const cases: Record<string, () => Promise<unknown>> = {
            'withTenant read (today)': () =>
                pgPort.withTenant(a.id, (trx) => trx.executeQuery(CompiledQuery.raw(PAGE, PAGE_PARAMS(org)))),
            'BEGIN READ ONLY + scope + read + COMMIT': () =>
                su
                    .transaction()
                    .setAccessMode('read only')
                    .execute(async (trx) => {
                        await sql`SELECT set_config('role', 'app_user', true), set_config('app.current_tenant', ${a.id}, true)`.execute(
                            trx,
                        )
                        return trx.executeQuery(CompiledQuery.raw(PAGE, PAGE_PARAMS(org)))
                    }),
            'plain function (caller casts, to_jsonb)': () =>
                su.executeQuery(
                    CompiledQuery.raw(`select * from ${FN_PLAIN}($1::uuid, $2::text, $3::jsonb)`, [
                        a.id,
                        plainText,
                        paramsJson(PAGE_PARAMS(org)),
                    ]),
                ),
            'describing function': () => viaPg(su, a.id, PAGE, PAGE_PARAMS(org)),
            'describing function, no handler': () => viaPg(su, a.id, PAGE, PAGE_PARAMS(org), FN_NO_HANDLER),
        }
        const out: Record<string, unknown> = {}
        for (const [name, run] of Object.entries(cases)) {
            for (let i = 0; i < 200; i++) await run()
            const samples: number[] = []
            for (let i = 0; i < TIMING_RUNS; i++) {
                const start = performance.now()
                await run()
                samples.push(performance.now() - start)
            }
            out[name] = stats(samples)
        }
        record('q2 pg timings (ms)', out)
    },
    600_000,
)
