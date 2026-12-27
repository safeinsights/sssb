// A SPIKE (safeinsights/sssb#1238): can one database function call describe AND run a tenant read on the RDS Data
// API? It answers the issue's four questions and its two open ones; the answer is recorded in
// docs/decisions/2026-12-27-describing-tenant-read-spike.md. The function below is a PROTOTYPE, created by this test
// in a database of its own: no migration ships it, and nothing in the kit calls it. Delete this file when #1233's
// function and its proofs land: they supersede it.
import { writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { ExecuteStatementCommand, type Field } from '@aws-sdk/client-rds-data'
import { CompiledQuery, sql, type Kysely } from 'kysely'
import { types } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { proveRlsCoverage } from '../../db/rls-coverage'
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
 * `role = app_user`, `app.current_tenant = ''` and `sssb.read_params = ''`, which Postgres restores when the call ends.
 * Its body:
 *
 * 1. makes the rest of the transaction read-only, first, before anything the caller's text runs;
 * 2. refuses a text with a semicolon, since PL/pgSQL's EXECUTE runs every statement in its string, and parameters that
 *    are not a jsonb array (a SQL NULL would otherwise skip the count check below and bind every parameter as NULL);
 * 3. sets the tenant and the parameters, transaction-locally (restored at exit by the settings above);
 * 4. PREPAREs the caller's text to learn its result types (and so its column count), then DEALLOCATEs it, and
 *    walks each result domain to its base type, which is what the wire protocol names a domain's column;
 * 5. PREPAREs a wrapper that returns each row as an array of each value's text OUTPUT form by position (`format('%s')`,
 *    which calls the type's output function, as the wire protocol does; `::text` does not for bool, inet, char(n)),
 *    with the column names (as `row_to_json` keeps them, duplicates included) on the first row. Its aliases are named
 *    from the call's random id, so no column of the caller's can capture them, and the caller's text ends a line, so
 *    a trailing `--` comment ends with it;
 * 6. returns a header row (parameter types, domains walked to their base as the dialect's describe does; result type
 *    OIDs) and then the rows. Each argument is cast to its type by its schema-qualified name. EXECUTE of a prepared statement is a utility command, which takes no USING parameters,
 *    so each argument reads its value from the transaction-local setting and casts it to its type: the values never
 *    enter any SQL text, and the EXECUTE's text is the same for every call of a shape;
 * 7. DEALLOCATEs the wrapper, and on any error, a cancel or a statement timeout included, DEALLOCATEs whatever it
 *    prepared before re-raising, because a prepared statement is session state that no rollback removes.
 *
 * Every operator and type the body names is qualified with pg_catalog: the function cannot pin search_path, since the
 * caller's text resolves its own names through it. The SQL text is the app's own code, as trusted as a `withTenant`
 * callback (#1233's trust model); values arrive only as parameters. `handler` and `readOnly` false are the negative
 * controls.
 */
const READ_FUNCTION = (name: string, { handler = true, readOnly = true } = {}) => `
CREATE FUNCTION ${name}(p_tenant pg_catalog.uuid, p_sql pg_catalog.text, p_params pg_catalog.jsonb)
RETURNS TABLE(head pg_catalog.jsonb, cells pg_catalog.jsonb)
LANGUAGE plpgsql VOLATILE
SET role = app_user
SET app.current_tenant = ''
SET sssb.read_params = ''
AS $f$
DECLARE
    v_id pg_catalog.text := pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text, '-', '');
    v_inner pg_catalog.text := pg_catalog.concat('sssb_ri_', v_id);
    v_outer pg_catalog.text := pg_catalog.concat('sssb_ro_', v_id);
    v_o pg_catalog.text := pg_catalog.concat('sssb_o_', v_id);
    v_q pg_catalog.text := pg_catalog.concat('sssb_q_', v_id);
    v_result pg_catalog.oid[];
    v_params pg_catalog.text[];
    v_casts pg_catalog.text[];
    v_n pg_catalog.int4;
    v_cols pg_catalog.text;
    v_aliases pg_catalog.text;
    v_args pg_catalog.text;
BEGIN
    ${readOnly ? "PERFORM pg_catalog.set_config('transaction_read_only', 'on', true);" : ''}
    IF pg_catalog.strpos(p_sql, ';') OPERATOR(pg_catalog.<>) 0 THEN
        RAISE EXCEPTION 'a tenant read is one statement with no semicolon' USING ERRCODE = '42601';
    END IF;
    IF pg_catalog.jsonb_typeof(p_params) IS NULL OR pg_catalog.jsonb_typeof(p_params) OPERATOR(pg_catalog.<>) 'array' THEN
        RAISE EXCEPTION 'a tenant read takes its parameters as a jsonb array' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_catalog.set_config('app.current_tenant', COALESCE(p_tenant::pg_catalog.text, ''), true);
    PERFORM pg_catalog.set_config('sssb.read_params', p_params::pg_catalog.text, true);
    ${handler ? 'BEGIN' : ''}
        EXECUTE pg_catalog.format(E'PREPARE %I AS %s\n', v_inner, p_sql);
        SELECT s.result_types::pg_catalog.oid[] INTO v_result
          FROM pg_catalog.pg_prepared_statements s WHERE s.name OPERATOR(pg_catalog.=) v_inner;
        EXECUTE pg_catalog.format('DEALLOCATE %I', v_inner);
        v_n := COALESCE(pg_catalog.array_length(v_result, 1), 0);
        IF v_n OPERATOR(pg_catalog.=) 0 THEN
            RAISE EXCEPTION 'a tenant read returns columns' USING ERRCODE = '42601';
        END IF;
        -- A domain's column is decoded as its base type, as the wire protocol's row description names it.
        FOR i IN 1 .. v_n LOOP
            WHILE (SELECT ty.typtype FROM pg_catalog.pg_type ty WHERE ty.oid OPERATOR(pg_catalog.=) v_result[i])
                  OPERATOR(pg_catalog.=) 'd' LOOP
                v_result[i] := (SELECT ty.typbasetype FROM pg_catalog.pg_type ty
                                 WHERE ty.oid OPERATOR(pg_catalog.=) v_result[i]);
            END LOOP;
        END LOOP;
        SELECT pg_catalog.string_agg(pg_catalog.format(
                   'CASE WHEN pg_catalog.num_nulls(%1$I.c%2$s) OPERATOR(pg_catalog.=) 0 '
                   'THEN pg_catalog.format(''%%s'', %1$I.c%2$s) END', v_q, i), ', ' ORDER BY i),
               pg_catalog.string_agg(pg_catalog.concat('c', i), ', ' ORDER BY i)
          INTO v_cols, v_aliases FROM pg_catalog.generate_series(1, v_n) AS i;
        EXECUTE pg_catalog.format(
            'PREPARE %1$I AS SELECT CASE WHEN pg_catalog.row_number() OVER () OPERATOR(pg_catalog.=) 1 THEN '
            '(SELECT pg_catalog.jsonb_agg(k) FROM pg_catalog.json_object_keys(pg_catalog.row_to_json(%2$I)) AS k) END, '
            'pg_catalog.to_jsonb(ARRAY[%3$s]::pg_catalog.text[]) FROM (%4$s\n) AS %2$I '
            'CROSS JOIN LATERAL (SELECT %2$I.*) AS %5$I(%6$s)',
            v_outer, v_o, v_cols, p_sql, v_q, v_aliases);
        WITH RECURSIVE params AS (
            SELECT u.i, u.t::pg_catalog.oid AS oid FROM pg_catalog.pg_prepared_statements p,
                pg_catalog.unnest(p.parameter_types) WITH ORDINALITY AS u(t, i) WHERE p.name OPERATOR(pg_catalog.=) v_outer
        ), walk AS (
            SELECT i, oid FROM params
            UNION ALL
            SELECT w.i, ty.typbasetype FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid OPERATOR(pg_catalog.=) w.oid
             WHERE ty.typtype OPERATOR(pg_catalog.=) 'd'
        )
        -- format_type's name for the header (the dialect's describe gives the same); a schema-qualified name for the
        -- casts, so no type on the caller's search_path can shadow it.
        SELECT COALESCE(pg_catalog.array_agg(pg_catalog.format_type(w.oid, -1) ORDER BY w.i), '{}'),
               COALESCE(pg_catalog.array_agg(pg_catalog.format('%I.%I', n.nspname, ty.typname) ORDER BY w.i), '{}')
          INTO v_params, v_casts
          FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid OPERATOR(pg_catalog.=) w.oid
          JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) ty.typnamespace
         WHERE ty.typtype OPERATOR(pg_catalog.<>) 'd';
        IF pg_catalog.jsonb_array_length(p_params) OPERATOR(pg_catalog.<>) COALESCE(pg_catalog.array_length(v_params, 1), 0) THEN
            RAISE EXCEPTION 'the read takes % parameters, and was sent %',
                COALESCE(pg_catalog.array_length(v_params, 1), 0), pg_catalog.jsonb_array_length(p_params)
                USING ERRCODE = '08P01';
        END IF;
        SELECT pg_catalog.string_agg(pg_catalog.format(
                   '(pg_catalog.current_setting(''sssb.read_params'')::pg_catalog.jsonb OPERATOR(pg_catalog.->>) %s)::%s',
                   u.i OPERATOR(pg_catalog.-) 1, u.t), ', ' ORDER BY u.i)
          INTO v_args FROM pg_catalog.unnest(v_casts) WITH ORDINALITY AS u(t, i);
        RETURN QUERY SELECT pg_catalog.jsonb_build_object('parameterTypes', pg_catalog.to_jsonb(v_params),
                                                          'resultTypes', pg_catalog.to_jsonb(v_result)), NULL::pg_catalog.jsonb;
        IF v_args IS NULL THEN
            RETURN QUERY EXECUTE pg_catalog.format('EXECUTE %I', v_outer);
        ELSE
            RETURN QUERY EXECUTE pg_catalog.format('EXECUTE %I(%s)', v_outer, v_args);
        END IF;
        EXECUTE pg_catalog.format('DEALLOCATE %I', v_outer);
    ${
        handler
            ? `EXCEPTION WHEN OTHERS OR query_canceled OR assert_failure THEN
        IF EXISTS (SELECT FROM pg_catalog.pg_prepared_statements WHERE name OPERATOR(pg_catalog.=) v_inner) THEN
            EXECUTE pg_catalog.format('DEALLOCATE %I', v_inner);
        END IF;
        IF EXISTS (SELECT FROM pg_catalog.pg_prepared_statements WHERE name OPERATOR(pg_catalog.=) v_outer) THEN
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
    // Domains, whose result columns the function must decode as their base type, as the wire does.
    await sql`CREATE DOMAIN spike_int_dom AS int4 CHECK (VALUE > 0)`.execute(su)
    await sql`CREATE DOMAIN spike_bool_dom AS bool`.execute(su)
    await sql`CREATE DOMAIN spike_doc_dom AS jsonb`.execute(su)
    await sql`CREATE DOMAIN spike_day_dom AS date`.execute(su)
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
    /** As Postgres's to_jsonb writes an oid: a string of digits. */
    resultTypes: (number | string)[]
    rows: Record<string, unknown>[]
    /** The raw text cells, by position, for the duplicate-name case. */
    cells: (string | null)[][]
    names: string[] | undefined
}

/** Decodes the function's answer: a header row, then rows of text by position, names on the first. */
function decode(records: { head: unknown; cells: unknown }[]): Described {
    const parse = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value)
    const header = parse(records[0]!.head) as { parameterTypes: string[]; resultTypes: (number | string)[] }
    const parsers = header.resultTypes.map((oid) => parserFor(Number(oid)))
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
            if (field.isNull) return null
            if (field.stringValue === undefined) throw new Error(`parameter ${i + 1} has no text form`)
            return field.stringValue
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
    (SELECT count(*) FROM pg_prepared_statements)::text AS prepared,
    pg_backend_pid()::text AS backend`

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
        $8::text as "null_param", 1.1::float8 as "float", '12:34:56.789'::time as "clock",
        '2026-10-02 19:02:03.123'::timestamp as "wall", 2::spike_int_dom as "dom_int", true::spike_bool_dom as "dom_yes",
        '{"k":1}'::spike_doc_dom as "dom_doc", '2026-10-03'::spike_day_dom as "dom_day", $9::spike_int_dom as "dom_param",
        1 as "dup", 2 as "dup"`
    const BATTERY_PARAMS = [
        9007199254740993n,
        9007199254740993n,
        '1.10',
        '2026-10-03',
        new Date('2026-10-02T19:02:03.123Z'),
        Buffer.from('dead', 'hex'),
        '6f1c1f55-6e3c-4a4e-9d5e-1c3a2a1b0c9d',
        null,
        7,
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
            record('q1 battery', {
                parameterTypes: dataApi.parameterTypes,
                resultTypes: dataApi.resultTypes,
                row: dataApi.cells[0],
            })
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
            // Each failure with the message that says it failed where it was meant to. Only the runtime error and the
            // parameter count fail after a PREPARE has succeeded, so only they reach the exception handler with
            // something to remove; in autocommit the tenant and read-only columns would be clean whatever the function
            // did (the statement's transaction ends them), so `prepared` and `who` are the columns that carry evidence.
            const failures: Record<string, [string, readonly unknown[], RegExp]> = {
                'a runtime error after both PREPAREs': [`select 1 / $1::int as "x"`, [0], /division by zero/],
                'a PREPARE that fails': [`select nope from dockets`, [], /column "nope" does not exist/],
                'a semicolon': [`select 1 as "x"; select 2`, [], /no semicolon/],
                'the wrong number of parameters': [`select $1::int as "x"`, [], /takes 1 parameters, and was sent 0/],
                'a statement with no result columns': [`select from "dockets" limit 1`, [], /returns columns/],
            }
            const errors: Record<string, string> = {}
            for (const [name, [text, parameters, expected]] of Object.entries(failures)) {
                errors[name] = await settle(() => viaDataApi(sticky, a.id, text, parameters))
                expect({ name, error: errors[name] }).toEqual({ name, error: expect.stringMatching(expected) })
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
            const login = (await state())[0]
            seen['runtime error error'] = [await settle(() => viaPg(conn, a.id, `select 1 / $1::int as "x"`, [0]))]
            seen['runtime error'] = await state()
            return { seen, login }
        })
        record('q3 pg', out.seen)
        expect(out.seen['runtime error error']![0]).toMatch(/division by zero/)
        for (const [when, state] of Object.entries(out.seen)) {
            if (when.endsWith('error error')) continue
            expect(state[0]).toBe(out.login)
            expect(state[2]).toBe('off')
            expect(state[3]).toBe('0')
            expect(['', '<unset>']).toContain(state[1])
        }
    })
})

// ---------------------------------------------------------------- 4. the conditions #1233 carries

describe("#1233's conditions, under the describing form", () => {
    /** Each write, with what refuses it: the read-only line for four, the wrapper's own subquery for two. */
    const writes: Record<string, [string, RegExp]> = {
        'a function that writes': [`select spike_write() as "w"`, /cannot execute INSERT in a read-only transaction/],
        nextval: [`select nextval('spike_seq') as "n"`, /cannot execute nextval\(\) in a read-only transaction/],
        'FOR UPDATE': [
            `select "id" from "dockets" limit 1 for update`,
            /cannot execute SELECT FOR UPDATE in a read-only transaction/,
        ],
        'turning read-only off': [
            `select set_config('transaction_read_only', 'off', true) as "s"`,
            /cannot set transaction read-write mode inside a read-only transaction/,
        ],
        'a modifying CTE': [
            `with w as (insert into spike_log values ('cte') returning note) select note from w`,
            /WITH clause containing a data-modifying statement must be at the top level/,
        ],
        'an INSERT … RETURNING as the read': [
            `insert into spike_log values ('direct') returning note`,
            /syntax error at or near "into"/,
        ],
    }

    test('writes are refused, and the control without the read-only line lets the writing function through', async () => {
        const a = tenants[0]!
        const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
        try {
            const refused: Record<string, string> = {}
            for (const [name, [text, expected]] of Object.entries(writes)) {
                refused[name] = await settle(() => viaDataApi(emulator, a.id, text, []))
                expect({ name, error: refused[name] }).toEqual({ name, error: expect.stringMatching(expected) })
            }
            expect((await sql<{ n: string }>`select count(*) as n from spike_log`.execute(su)).rows[0]!.n).toBe('0')
            // The control: the same six without the read-only line. The four it refused now run; the wrapper's two
            // are refused as before.
            const withoutReadOnly: Record<string, string> = {}
            for (const [name, [text]] of Object.entries(writes)) {
                withoutReadOnly[name] = await settle(() => viaDataApi(emulator, a.id, text, [], FN_NO_READ_ONLY))
            }
            record('q4 writes', { refused, withoutReadOnly })
            for (const name of ['a function that writes', 'nextval', 'FOR UPDATE', 'turning read-only off']) {
                expect({ name, error: withoutReadOnly[name] }).toEqual({ name, error: '' })
            }
            for (const name of ['a modifying CTE', 'an INSERT … RETURNING as the read']) {
                expect({ name, error: withoutReadOnly[name] }).toEqual({ name, error: refused[name] })
            }
            expect((await sql<{ n: string }>`select count(*) as n from spike_log`.execute(su)).rows[0]!.n).toBe('1')
        } finally {
            await sql`DELETE FROM spike_log`.execute(su)
            await emulator.close()
        }
    })

    test('construction: parameters that are not an array, a column that names an alias, a trailing comment', async () => {
        const a = tenants[0]!
        const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
        try {
            const nullParams = await settle(() =>
                emulator.send(
                    new ExecuteStatementCommand({
                        ...EMULATED_ARNS,
                        database: DATABASE,
                        sql: CALL(FN),
                        parameters: [
                            { name: 't', value: { stringValue: a.id } },
                            {
                                name: 'q',
                                value: {
                                    stringValue: `select "id" from "dockets" where ($1::uuid is null or "org_id" = $1)`,
                                },
                            },
                            { name: 'p', value: { isNull: true } },
                        ],
                    }),
                ),
            )
            expect(nullParams).toMatch(/jsonb array/)
            const objectParams = await settle(() =>
                su.executeQuery(
                    CompiledQuery.raw(`select * from ${FN}($1::uuid, 'select 1 as "x"', '{}'::jsonb)`, [a.id]),
                ),
            )
            expect(objectParams).toMatch(/jsonb array/)
            const aliasNames = await viaDataApi(emulator, a.id, `select 1 as "o", 2 as "q", 3 as "c1"`, [])
            expect(aliasNames.rows).toEqual([{ o: 1, q: 2, c1: 3 }])
            const wholeRow = await viaDataApi(emulator, a.id, `select t as "o", 1 as "x" from "dockets" t limit 1`, [])
            expect(wholeRow.names).toEqual(['o', 'x'])
            const comment = await viaDataApi(emulator, a.id, `select 1 as "x" -- a note`, [])
            expect(comment.rows).toEqual([{ x: 1 }])
            record('q4 construction', {
                nullParams,
                objectParams,
                aliasNames: aliasNames.rows,
                wholeRow: wholeRow.names,
            })
        } finally {
            await emulator.close()
        }
    })

    test('a statement timeout cancels the read, and the handler still removes what it prepared', async () => {
        const a = tenants[0]!
        const out = await su.connection().execute(async (conn) => {
            await sql`SET statement_timeout = '300ms'`.execute(conn)
            const error = await settle(() => viaPg(conn, a.id, `select pg_sleep(5) as "x"`, []))
            await sql`RESET statement_timeout`.execute(conn)
            const state = Object.values(
                (await conn.executeQuery<Record<string, string>>(CompiledQuery.raw(STATE_SQL))).rows[0]!,
            )
            return { error, state }
        })
        record('q3 statement timeout', out)
        expect(out.error).toMatch(/statement timeout/)
        expect(out.state[2]).toBe('off')
        expect(out.state[3]).toBe('0')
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
            const login = (await sql<{ who: string }>`select current_user::text as who`.execute(conn)).rows[0]!.who
            await sql`BEGIN`.execute(conn)
            try {
                await viaPg(conn, a.id, PAGE, PAGE_PARAMS(a.orgs[0]!))
                const state = (await conn.executeQuery<Record<string, string>>(CompiledQuery.raw(STATE_SQL))).rows[0]!
                const write = await settle(() => sql`insert into spike_log values ('after')`.execute(conn))
                return { state, write, login }
            } finally {
                await sql`ROLLBACK`.execute(conn)
            }
        })
        record('q4 inside a transaction', out)
        expect(out.state['read_only']).toBe('on')
        // Inside one transaction these are evidence, as in autocommit they are not: the role and the tenant the
        // function set for its own run were restored when it returned.
        expect(out.state['who']).toBe(out.login)
        expect(['', '<unset>']).toContain(out.state['tenant'])
        expect(out.write).toMatch(/read-only transaction/)
    })

    test('the unchanged RLS coverage check passes the revoked function, and fails it once PUBLIC may execute it', async () => {
        const failuresNaming = async () => {
            let said = ''
            await proveRlsCoverage(su, (actual) => ({
                toBe: () => {
                    said = String(actual)
                },
            }))
            return said.split('\n').filter((line) => line.includes(`${FN}(`))
        }
        const revoked = await failuresNaming()
        await sql.raw(`GRANT EXECUTE ON FUNCTION ${FN}(uuid, text, jsonb) TO PUBLIC`).execute(su)
        let granted: string[]
        try {
            granted = await failuresNaming()
        } finally {
            await sql.raw(`REVOKE EXECUTE ON FUNCTION ${FN}(uuid, text, jsonb) FROM PUBLIC`).execute(su)
        }
        record('q4 coverage check', { revoked, granted })
        expect(revoked).toEqual([])
        expect(granted).toHaveLength(1)
        expect(granted[0]).toMatch(/whose settings switch its role/)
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
                config: ['role=app_user', 'app.current_tenant=', 'sssb.read_params='],
                definer: false,
                app_user: false,
                public: false,
            },
        ])
    })
})

// ---------------------------------------------------------------- open question: naming under concurrency

test('32 calls at once over 4 connections each get their own rows, and leave no statement on any connection', async () => {
    const a = tenants[0]!
    const many = new RdsDataEmulator(server.urlFor(DATABASE), { resetConnections: false, maxConnections: 4 })
    const byOrg = `select "id", "org_id" from "dockets" where "org_id" = $1 order by "created_at" desc limit 21`
    try {
        const results = await Promise.all(
            Array.from({ length: 32 }, (_, i) => viaDataApi(many, a.id, byOrg, [a.orgs[i % 2]!])),
        )
        results.forEach((result, i) => {
            expect(result.rows).toHaveLength(21)
            expect(new Set(result.rows.map((row) => row['org_id']))).toEqual(new Set([a.orgs[i % 2]]))
        })
        // Four reads at once take the pool's four connections, one each (checked by their backends).
        const states = await Promise.all(Array.from({ length: 4 }, () => stateVia(many)))
        expect(new Set(states.map((state) => state[4])).size).toBe(4)
        for (const state of states) expect(state[3]).toBe('0')
        record('naming under concurrency', { calls: 32, connections: 4, prepared: states.map((state) => state[3]) })
    } finally {
        await many.close()
    }
})

// ---------------------------------------------------------------- 2. what it costs

test('calls on the emulator: today’s dialect against the describing function, cold and warm', async () => {
    const a = tenants[0]!
    const emulator = new RdsDataEmulator(server.urlFor(DATABASE))
    // A secret of its own, so it starts with nothing learned.
    const port = createRealDataApiDb({ ...EMULATED_ARNS, secretArn: 'cold', database: DATABASE, client: emulator })
    try {
        const read = () =>
            port.withTenant(a.id, (trx) =>
                trx
                    .selectFrom('dockets')
                    .select(['id', 'label', 'status', 'created_at'])
                    .where('org_id', '=', a.orgs[0]!)
                    .where('created_at', '<', new Date(Date.now() + 60_000) as never)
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
        // The function's 1 holds by construction (the client makes one call and caches nothing); today's are measured. The
        // cold read made 10 before the one-call describe (safeinsights/sssb#1230).
        expect(describing).toBe(1)
        expect({ todayCold, todayWarm }).toEqual({ todayCold: 6, todayWarm: 4 })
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
        // Interleaved, a run of each case in turn, so no case runs warmer or on a quieter machine than another.
        const samples = new Map(Object.keys(cases).map((name) => [name, [] as number[]]))
        for (let i = 0; i < 200 + TIMING_RUNS; i++) {
            for (const [name, run] of Object.entries(cases)) {
                const start = performance.now()
                await run()
                if (i >= 200) samples.get(name)!.push(performance.now() - start)
            }
        }
        const out = Object.fromEntries([...samples].map(([name, taken]) => [name, stats(taken)]))
        record('q2 pg timings (ms)', out)
    },
    600_000,
)
