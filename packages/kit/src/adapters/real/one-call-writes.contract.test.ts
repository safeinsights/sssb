import { writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import {
    BeginTransactionCommand,
    CommitTransactionCommand,
    ExecuteStatementCommand,
    RollbackTransactionCommand,
    type ExecuteStatementCommandOutput,
} from '@aws-sdk/client-rds-data'
import {
    CompiledQuery,
    Kysely,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
    sql,
    type DatabaseConnection,
    type Driver,
    type QueryResult,
    type Transaction,
} from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { recordAuditEventIn } from '../../db/audit'
import { baseTypeNames } from '../../db/describe-sql'
import { proveRlsCoverage } from '../../db/rls-coverage'
import type { DB } from '../../db/schema'
import { revokePersonalTokensIn } from '../../db/personal-tokens'
import { enqueueWebhookEventIn, createEndpoint } from '../../db/webhooks'
import { textValue } from '../../db/typed-value'
import { runWithTenant } from '../../db/with-tenant'
import type { DbPort } from '../../ports/db'
import { EMULATED_ARNS } from './contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'
import { createRealDataApiDb } from './db-data-api'
import {
    decodeRow,
    decodeText,
    leadingKeyword,
    normalizeDatabaseError,
    sqlSegments,
    toSqlParameter,
} from './rds-data-codec'
import type { RdsDataCommand } from './rds-data-dialect'
import { RdsDataEmulator } from './rds-data-emulator'

/**
 * A SPIKE (safeinsights/sssb#1369), and no part of what ships: can a statement inside a transaction be described and run
 * in ONE Data API call, and can the transaction's scope travel with it? Everything it needs is in this file: the
 * function, and a driver that uses it. docs/decisions/2026-12-29-one-call-writes.md is what came of it.
 *
 * The first cases compare each statement with the same one sent alone, through SSSB's `pg` driver, in a transaction scoped as
 * `withTenant` scopes it: the same rows, the same count, or the same error to its constraint and column.
 */

const DATABASE = 'sssb_one_call_writes'
const LOGIN = { user: 'sssb_spike_login', password: 'spike' }

/** What every call opens with. The function reads it back (`current_query()`): see the guard. */
const CALL = 'SELECT head, cells FROM public.sssb_spike_run('

/**
 * `p_parts` is the statement cut at its placeholders: texts, and between them the parameters' numbers. So the function
 * writes it twice without reading SQL: with `$n`, for Postgres to infer the types, and with `(($1)[n]::type)`, to run.
 * The second is the text the driver sends today, `(CAST(:kpn AS type))`, with its values still parameters.
 */
const RUN_BODY = `
DECLARE
    v_name pg_catalog.text := pg_catalog.concat('sssb_run_', pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text, '-', ''));
    v_stack pg_catalog.text;
    v_params pg_catalog.text[];
    v_sql pg_catalog.text;
    v_types pg_catalog.text[];
    v_result pg_catalog.text[];
    v_row pg_catalog.record;
    v_returns pg_catalog.bool;
    v_count pg_catalog.int8 := 0;
BEGIN
    GET DIAGNOSTICS v_stack = PG_CONTEXT;
    IF pg_catalog.strpos(v_stack, E'\\n') OPERATOR(pg_catalog.>) 0
        OR pg_catalog.starts_with(pg_catalog.current_query(), '${CALL}') IS NOT TRUE THEN
        RAISE EXCEPTION 'sssb_spike_run: is called by the driver alone, never from a statement'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_parts IS NULL THEN
        RETURN QUERY SELECT pg_catalog.jsonb_build_object('ready', true), NULL::pg_catalog.text;
        RETURN;
    END IF;
    IF p_tenant IS NULL THEN
        RAISE EXCEPTION 'sssb_spike_run: names no tenant' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT pg_catalog.pg_has_role('app_user', CURRENT_USER, 'USAGE') THEN
        PERFORM pg_catalog.set_config('role', 'app_user', true);
    END IF;
    PERFORM pg_catalog.set_config('app.current_tenant', p_tenant, true);
    SELECT pg_catalog.string_agg(CASE pg_catalog.json_typeof(e.v) WHEN 'number' THEN pg_catalog.concat('$', e.v #>> '{}')
               ELSE e.v #>> '{}' END, '' ORDER BY e.i)
    INTO v_sql FROM pg_catalog.json_array_elements(p_parts) WITH ORDINALITY AS e(v, i);
    IF v_sql IS NULL OR pg_catalog.strpos(v_sql, ';') OPERATOR(pg_catalog.>) 0 THEN
        RAISE EXCEPTION 'sssb_spike_run: takes one statement with no semicolon in it'
            USING ERRCODE = 'feature_not_supported';
    END IF;
    EXECUTE pg_catalog.format('PREPARE %I AS %s', v_name, v_sql);
    SELECT ${baseTypeNames('p.parameter_types')}, ${baseTypeNames('p.result_types')}, p.result_types IS NOT NULL
    INTO v_types, v_result, v_returns
    FROM pg_catalog.pg_prepared_statements p WHERE p.name OPERATOR(pg_catalog.=) v_name;
    EXECUTE pg_catalog.format('DEALLOCATE %I', v_name);
    v_params := ARRAY(SELECT e.v FROM pg_catalog.json_array_elements_text(p_params) WITH ORDINALITY AS e(v, i) ORDER BY e.i);
    IF pg_catalog.cardinality(v_params) OPERATOR(pg_catalog.<>) pg_catalog.cardinality(v_types) THEN
        RAISE EXCEPTION 'sssb_spike_run: the statement takes % parameters, and was sent %',
            pg_catalog.cardinality(v_types), pg_catalog.cardinality(v_params) USING ERRCODE = 'protocol_violation';
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.json_array_elements(p_parts) AS e(v)
               WHERE pg_catalog.json_typeof(e.v) OPERATOR(pg_catalog.=) 'number'
                 AND (e.v #>> '{}')::pg_catalog.int4 OPERATOR(pg_catalog.>) pg_catalog.cardinality(v_types)) THEN
        RAISE EXCEPTION 'sssb_spike_run: a placeholder was read where Postgres has none' USING ERRCODE = 'protocol_violation';
    END IF;
    SELECT pg_catalog.string_agg(CASE pg_catalog.json_typeof(e.v)
               WHEN 'number' THEN pg_catalog.format('(($1)[%s]::%s)', e.v #>> '{}', v_types[(e.v #>> '{}')::pg_catalog.int4])
               ELSE e.v #>> '{}' END, '' ORDER BY e.i)
    INTO v_sql FROM pg_catalog.json_array_elements(p_parts) WITH ORDINALITY AS e(v, i);
    IF NOT v_returns THEN
        EXECUTE v_sql USING v_params;
        GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSE
        FOR v_row IN EXECUTE v_sql USING v_params LOOP
            v_count := v_count OPERATOR(pg_catalog.+) 1;
            RETURN QUERY SELECT CASE WHEN v_count OPERATOR(pg_catalog.=) 1 THEN
                (SELECT pg_catalog.jsonb_agg(k.name ORDER BY k.i)
                 FROM pg_catalog.json_object_keys(pg_catalog.row_to_json(v_row)) WITH ORDINALITY AS k(name, i)) END,
                pg_catalog.format('%s', v_row);
        END LOOP;
    END IF;
    RETURN QUERY SELECT pg_catalog.jsonb_build_object('types', v_result, 'count', v_count, 'returns', v_returns), NULL::pg_catalog.text;
END
`

const CREATE_RUN = `
    CREATE FUNCTION public.sssb_spike_run(p_tenant pg_catalog.text, p_parts pg_catalog.json, p_params pg_catalog.json)
    RETURNS TABLE(head pg_catalog.jsonb, cells pg_catalog.text) LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
    AS $fn$${RUN_BODY}$fn$`

/** A composite's output text, `(1,"a ""b""",)`: each value as its type writes it, by position; nothing at all is NULL. */
function parseComposite(text: string): (string | null)[] {
    const cells: (string | null)[] = []
    let i = 1
    for (;;) {
        let cell: string | null = null
        while (text[i] !== ',' && !(text[i] === ')' && i === text.length - 1)) {
            cell ??= ''
            if (text[i] === '"') {
                for (i += 1; ; i += 1) {
                    if (text[i] === '"' && text[i + 1] === '"') i += 1
                    else if (text[i] === '\\') i += 1
                    else if (text[i] === '"') break
                    cell += text[i]
                }
                i += 1
            } else {
                cell += text[i]
                i += 1
            }
        }
        cells.push(cell)
        if (text[i] === ')') return cells
        i += 1
    }
}

/** Read-only, and of nothing but itself: does Postgres see the text the Data API was sent, from its first letter? */
const LIVE_QUESTION =
    "SELECT starts_with(current_query(), 'SELECT starts_with(current_query(), ') AS as_sent, current_query() AS text, CAST(:p AS text) AS p"

const PLACEHOLDER = /(?<![A-Za-z0-9_$\u0080-\uffff])\$(\d+)/

/** The statement cut at its placeholders, by the driver's own reading of what is code. */
function partsOf(statement: string): (string | number)[] {
    const parts: (string | number)[] = ['']
    for (const { text, code } of sqlSegments(statement)) {
        const pieces = code ? text.split(PLACEHOLDER) : [text]
        for (const [i, piece] of pieces.entries()) {
            if (i % 2 === 1) parts.push(Number(piece), '')
            else parts[parts.length - 1] = `${parts.at(-1)}${piece}`
        }
    }
    return parts
}

type Send = (command: RdsDataCommand) => Promise<unknown>

/**
 * What the function can be asked to run: what PREPARE takes, with no semicolon in it, and no `SELECT … INTO`, which
 * PL/pgSQL will not run. The rest goes plain.
 */
function takes(statement: string): boolean {
    const keyword = leadingKeyword(statement)
    const code = sqlSegments(statement).map((segment) => (segment.code ? segment.text : ' '))
    return (
        !statement.includes(';') &&
        ['select', 'insert', 'update', 'delete', 'merge', 'with', 'values'].includes(keyword) &&
        !(keyword === 'select' && /\binto\b/i.test(code.join('')))
    )
}

/** Half a surrogate pair, which JSON's readers refuse and node-postgres sends as U+FFFD. */
const wellFormed = (text: string) => text.replace(/\p{Surrogate}/gu, '\ufffd')

/**
 * A transaction whose every statement is one call. Each names the tenant, not the first alone, so none runs in another
 * scope whatever became of the ones before it. A statement the function cannot take is sent plain, and only once the
 * transaction is known to have its scope: a savepoint too, so that no rollback to one can take the scope back.
 */
class SpikeConnection implements DatabaseConnection {
    transactionId: string | undefined
    tenantId = ''
    scoped = false
    failed = false
    readonly send: Send
    constructor(send: Send) {
        this.send = send
    }

    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
        try {
            if (takes(compiled.sql)) {
                const result = await this.#inOneCall<R>(compiled)
                this.scoped = true
                return result
            }
            if (compiled.parameters.length > 0) throw new Error('the spike sends no plain statement with parameters')
            // `ROLLBACK TO` runs nothing of the app's, and must come first: until it, an aborted transaction takes no scope.
            const recovers = leadingKeyword(compiled.sql) === 'rollback'
            if (!this.scoped && !recovers) {
                await this.#statement(
                    "SELECT set_config('role', 'app_user', true), set_config('app.current_tenant', CAST(:kp1 AS text), true)",
                    [this.tenantId],
                )
                this.scoped = true
            }
            const { records, columnMetadata } = await this.#statement(compiled.sql, [])
            // Postgres's way back: what failed since the savepoint is undone, and a scope taken since with it.
            if (recovers) Object.assign(this, { failed: false, scoped: false })
            const rows = (records ?? []).map((record) => decodeRow(record, columnMetadata ?? []))
            return { rows: rows as R[] }
        } catch (error) {
            // Whether it ran is not known, so neither is the scope.
            this.scoped = false
            this.failed = true
            throw error
        }
    }

    async #statement(statement: string, values: readonly (string | null)[]): Promise<ExecuteStatementCommandOutput> {
        const { transactionId } = this
        const command = new ExecuteStatementCommand({
            ...{ ...EMULATED_ARNS, database: DATABASE, transactionId, sql: statement },
            parameters: values.map((value, i) => toSqlParameter(i + 1, value)),
            includeResultMetadata: true,
        })
        try {
            return (await this.send(command)) as ExecuteStatementCommandOutput
        } catch (error) {
            throw normalizeDatabaseError(error)
        }
    }

    async #inOneCall<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
        const texts = compiled.parameters.map((value, i) => {
            const { value: sent } = toSqlParameter(i + 1, value)
            return sent && 'stringValue' in sent ? wellFormed(sent.stringValue!) : null
        })
        const { records = [] } = await this.#statement(
            `${CALL}CAST(:kp1 AS text), CAST(:kp2 AS json), CAST(:kp3 AS json))`,
            [this.tenantId, JSON.stringify(partsOf(wellFormed(compiled.sql))), JSON.stringify(texts)],
        )
        const tail = JSON.parse(records.at(-1)![0]!.stringValue!) as {
            types: string[]
            count: number
            returns: boolean
        }
        const names = records.length > 1 ? (JSON.parse(records[0]![0]!.stringValue ?? '[]') as string[]) : []
        const rows = records.slice(0, -1).map((record) => {
            const cells = parseComposite(record[1]!.stringValue!)
            return Object.fromEntries(
                names.map((name, i) => [name, cells[i] === null ? null : decodeText(cells[i]!, tail.types[i]!)]),
            )
        })
        const dml = ['insert', 'update', 'delete', 'merge'].includes(leadingKeyword(compiled.sql))
        return { rows: rows as R[], ...(dml || !tail.returns ? { numAffectedRows: BigInt(tail.count) } : {}) }
    }

    // eslint-disable-next-line require-yield -- refuses before its first chunk, as the Data API driver does
    async *streamQuery(): AsyncIterableIterator<never> {
        throw new Error('no stream')
    }
}

function spikeDb(send: Send, tenantId: string): Kysely<DB> {
    const driver: Driver = {
        init: async () => undefined,
        acquireConnection: async () => new SpikeConnection(send),
        releaseConnection: async () => undefined,
        destroy: async () => undefined,
        async beginTransaction(connection) {
            const begun = await send(new BeginTransactionCommand({ ...EMULATED_ARNS, database: DATABASE }))
            Object.assign(connection, {
                transactionId: (begun as { transactionId: string }).transactionId,
                tenantId,
            })
        },
        async commitTransaction(connection) {
            const { transactionId, failed } = connection as SpikeConnection
            // As the driver does: a transaction a statement of failed is never committed.
            if (failed) throw new Error('current transaction is aborted')
            await send(new CommitTransactionCommand({ ...EMULATED_ARNS, transactionId })).catch((error: unknown) => {
                throw normalizeDatabaseError(error)
            })
        },
        async rollbackTransaction(connection) {
            const { transactionId } = connection as SpikeConnection
            await send(new RollbackTransactionCommand({ ...EMULATED_ARNS, transactionId })).catch(() => undefined)
        },
    }
    return new Kysely<DB>({
        dialect: {
            createAdapter: () => new PostgresAdapter(),
            createDriver: () => driver,
            createIntrospector: (db) => new PostgresIntrospector(db),
            createQueryCompiler: () => new PostgresQueryCompiler(),
        },
    })
}

/** `withTenant` as it would be: no scope statement of its own. */
const spikeTenant = <T>(send: Send, tenantId: string, fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> =>
    spikeDb(send, tenantId).transaction().execute(fn)

/**
 * The port as it would be: asked once whether the function is there and answers, outside any transaction, and today's
 * calls wherever it does not. The question carries no value of anyone's, so nobody's words can answer it.
 */
function spikePort(real: DbPort, send: Send): DbPort {
    let ready: Promise<boolean> | undefined
    const ask = () =>
        send(
            new ExecuteStatementCommand({
                ...{ ...EMULATED_ARNS, database: DATABASE, sql: `${CALL}NULL, NULL, NULL)` },
            }),
        ).then(
            () => true,
            () => false,
        )
    return {
        ...real,
        withTenant: async (id, fn, work) =>
            !work?.readOnly && (await (ready ??= ask())) ? spikeTenant(send, id, fn) : real.withTenant(id, fn, work),
    }
}

let server: ContractServer
let viaPg: DbPort
let owner: Kysely<DB>
let emulator: RdsDataEmulator
let spike: Send
const sent: string[] = []
const harbor = { id: '', org: '' }
const lakeside = { id: '', org: '' }
const MADE = '11111111-1111-4111-8111-111111111111'
const FIRST = '22222222-2222-4222-8222-222222222222'
const FOREIGN = '33333333-3333-4333-8333-333333333333'

beforeAll(async () => {
    server = await startContractServer('sssb-one-call-writes')
    await server.recreateDatabase(DATABASE)
    const port = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    owner = port.getDb()
    await port.migrateToLatest()
    for (const [slug, team] of [
        ['harbor', harbor],
        ['lakeside', lakeside],
    ] as const) {
        const { id } = await owner
            .insertInto('tenants')
            .values({ slug, name: slug })
            .returning('id')
            .executeTakeFirstOrThrow()
        const org = await owner
            .insertInto('organizations')
            .values({ tenant_id: id, slug: 'depot', name: 'Depot' })
            .returning('id')
            .executeTakeFirstOrThrow()
        Object.assign(team, { id, org: org.id })
    }
    const statements = [
        `DROP ROLE IF EXISTS ${LOGIN.user}`,
        `CREATE ROLE ${LOGIN.user} LOGIN PASSWORD '${LOGIN.password}'`,
        `GRANT app_user TO ${LOGIN.user}`,
        `GRANT EXECUTE ON FUNCTION public.sssb_tenant_read(text, text, jsonb) TO ${LOGIN.user}`,
        'GRANT DELETE ON dockets TO app_user',
        // What a trigger sees of who runs it, and in what tenant; and a definer function's own view of it.
        'CREATE TABLE seen (n serial, who text, session text, tenant text, depth int, definer text)',
        `CREATE FUNCTION as_definer() RETURNS text LANGUAGE sql SECURITY DEFINER
         AS $$ SELECT current_user || ' ' || session_user || ' ' || current_setting('app.current_tenant', true) $$`,
        `CREATE FUNCTION note_it() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            INSERT INTO seen (who, session, tenant, depth, definer) VALUES
                (current_user, session_user, current_setting('app.current_tenant', true), pg_trigger_depth(), as_definer());
            RETURN NULL;
         END $$`,
        'GRANT SELECT, INSERT ON seen TO app_user',
        'GRANT USAGE ON SEQUENCE seen_n_seq TO app_user',
        'CREATE TRIGGER noted AFTER INSERT OR UPDATE OR DELETE ON dockets FOR EACH ROW EXECUTE FUNCTION note_it()',
        `CREATE TABLE odd (
            tenant_id uuid NOT NULL, n int PRIMARY KEY, code text UNIQUE, qty int CHECK (qty > 0),
            docket uuid REFERENCES dockets (id) DEFERRABLE INITIALLY IMMEDIATE, needed text NOT NULL DEFAULT 'x')`,
        'ALTER TABLE odd ENABLE ROW LEVEL SECURITY',
        'ALTER TABLE odd FORCE ROW LEVEL SECURITY',
        `CREATE POLICY tenant_isolation ON odd USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)`,
        'GRANT SELECT, INSERT, UPDATE ON odd TO app_user',
        'CREATE DOMAIN berth AS int4 CHECK (VALUE > 0)',
        `CREATE TYPE tide AS ENUM ('ebb', 'flood tide')`,
        `CREATE TABLE battery (id int PRIMARY KEY, i8 int8, num numeric, f8 float8, d date, ts timestamp, tz timestamptz,
            b bytea, u uuid, j jsonb, js json, ok bool, ip inet, c4 char(4), vc varchar(3), txt text, ta text[], ia int[],
            be berth, ti tide)`,
        'GRANT SELECT, INSERT, UPDATE, DELETE ON battery TO app_user',
    ]
    for (const statement of statements) await sql.raw(statement).execute(owner)
    await sql`INSERT INTO dockets (id, tenant_id, org_id, label, body, created_by_user_id) VALUES
        (${FIRST}::uuid, ${harbor.id}::uuid, ${harbor.org}::uuid, 'first', 'b', 'user_ana'),
        (${FOREIGN}::uuid, ${lakeside.id}::uuid, ${lakeside.org}::uuid, 'foreign', 'b', 'user_bo')`.execute(owner)
    await sql`INSERT INTO odd (tenant_id, n, code, qty) VALUES
        (${harbor.id}::uuid, 1, 'one', 1), (${lakeside.id}::uuid, 2, 'two', 2)`.execute(owner)
    // The rows above fired the trigger too.
    await sql`TRUNCATE seen`.execute(owner)
    await sql.raw(CREATE_RUN).execute(owner)
    // A login that is no superuser, as Aurora's owner is none: row-level security holds it, and so it does what it runs.
    viaPg = createRealDb(server.urlFor(DATABASE, LOGIN), CONTRACT_SSL)
    emulator = new RdsDataEmulator(server.urlFor(DATABASE, LOGIN))
    spike = (command) => {
        sent.push(
            command instanceof ExecuteStatementCommand ? 'run' : command.constructor.name.replace('Transaction', ' '),
        )
        return emulator.send(command)
    }
}, 180_000)

afterAll(async () => {
    await viaPg?.getDb().destroy()
    await emulator?.close()
    // A role is the whole server's, which on CI other suites share.
    if (owner) {
        await sql.raw(`DROP OWNED BY ${LOGIN.user}`).execute(owner)
        await sql.raw(`DROP ROLE ${LOGIN.user}`).execute(owner)
    }
    await owner?.destroy()
    await server?.stop()
})

const UNDO = new Error('undo')
type Outcome = { rows: unknown[]; affected?: string } | Record<string, unknown>

/** What a piece of work came to, or how it failed: to the words, the code and what they name. Undone either way. */
async function outcomeOf(
    within: (fn: (trx: Transaction<DB>) => Promise<void>) => Promise<void>,
    work: (trx: Transaction<DB>) => Promise<QueryResult<unknown>>,
): Promise<Outcome> {
    let outcome: Outcome | undefined
    try {
        await within(async (trx) => {
            const { rows, numAffectedRows } = await work(trx)
            outcome = { rows, ...(numAffectedRows === undefined ? {} : { affected: String(numAffectedRows) }) }
            throw UNDO
        })
    } catch (error) {
        if (error === UNDO) return outcome!
        // Postgres's own error, which the emulator keeps beneath the Data API's.
        let own = error as { cause?: unknown; code?: string; message: string } & Record<string, unknown>
        while (own.cause) own = own.cause as typeof own
        const { code, constraint, column, table, detail, message } = own
        return { code, constraint, column, table, detail, message }
    }
    throw new Error('unreachable')
}

/** The same work alone over `pg` and through the spike's driver. */
async function both(work: (trx: Transaction<DB>) => Promise<QueryResult<unknown>>, tenant = harbor.id) {
    const alone = await outcomeOf((fn) => viaPg.withTenant(tenant, fn), work)
    const once = await outcomeOf((fn) => spikeTenant(spike, tenant, fn), work)
    return { alone, once }
}

/** One call of the function by hand, in a transaction or alone. */
const call = (tenant: string | null, statement: string, transactionId?: string) =>
    emulator.send(
        new ExecuteStatementCommand({
            ...{ ...EMULATED_ARNS, database: DATABASE, transactionId },
            sql: `${CALL}CAST(:kp1 AS text), CAST(:kp2 AS json), CAST(:kp3 AS json))`,
            parameters: [tenant, JSON.stringify([statement]), '[]'].map((value, i) => toSqlParameter(i + 1, value)),
        }),
    ) as Promise<ExecuteStatementCommandOutput>

const raw =
    (text: string, ...parameters: unknown[]) =>
    (trx: Transaction<DB>) =>
        trx.executeQuery(CompiledQuery.raw(text, parameters))

describe('one call describes and runs a statement of a transaction, as if it had been sent alone', () => {
    const INSERT =
        'insert into dockets (id, tenant_id, org_id, label, body, created_by_user_id) values ($1, $2, $3, $4, $5, $6)'
    const row = () => [MADE, harbor.id, harbor.org, `it's "$1" :kp1 \\ {a,b}`, '(1,"x")', 'user_ana']

    test.each<[string, () => (trx: Transaction<DB>) => Promise<QueryResult<unknown>>]>([
        ['an insert', () => raw(INSERT, ...row())],
        ['an insert, returning', () => raw(`${INSERT} returning id, label, body, status, due_on`, ...row())],
        ['an update of one', () => raw('update dockets set label = $1 where id = $2', 'new', FIRST)],
        ['an update of none', () => raw('update dockets set label = $1 where id = $2', 'new', MADE)],
        ['an update of another tenant’s', () => raw('update dockets set label = $1 where id = $2', 'new', FOREIGN)],
        ['an update, returning', () => raw('update dockets set label = $1 where id = $2 returning *', 'n', FIRST)],
        ['a delete', () => raw('delete from dockets where label = $1', 'first')],
        ['a delete of every row it may see', () => raw('delete from dockets')],
        ['a delete, returning', () => raw('delete from dockets where id = $1 returning id, label', FIRST)],
        [
            'an upsert that inserts nothing',
            () => raw('insert into odd (tenant_id, n) values ($1, $2) on conflict do nothing', harbor.id, 1),
        ],
        [
            'an upsert that updates, returning',
            () =>
                raw(
                    'insert into odd (tenant_id, n, qty) values ($1, $2, $3) on conflict (n) do update set qty = odd.qty + $4 returning n, qty',
                    ...[harbor.id, 1, 5, 7],
                ),
        ],
        [
            'an insert of several rows with a default',
            () =>
                raw(
                    'insert into odd (tenant_id, n, needed) values ($1, $2, default), ($1, $3, $4) returning needed',
                    harbor.id,
                    7,
                    8,
                    'y',
                ),
        ],
        [
            'a WITH that reads, then an insert',
            () =>
                raw('with s as (select $1::int as n) insert into odd (tenant_id, n) select $2, n from s', 9, harbor.id),
        ],
        [
            'a WITH that writes, then a read',
            () =>
                raw(
                    'with made as (insert into odd (tenant_id, n) values ($1, $2) returning n) select n + $3 as n from made',
                    harbor.id,
                    9,
                    1,
                ),
        ],
        ['a read that locks its rows', () => raw('select label from dockets where id = $1 for update', FIRST)],
        [
            'a read that skips what is locked',
            () => raw('select n from odd where qty > $1 order by n for update skip locked', 0),
        ],
        [
            'a read in order, of two columns with one name',
            () => raw('select n as x, code as x from odd order by n desc limit $1', 5),
        ],
        ['a read of no rows', () => raw('select * from odd where n = $1', 99)],
        [
            'an advisory lock, which returns nothing',
            () => raw('select pg_advisory_xact_lock(hashtextextended($1, 0))', 'k'),
        ],
        ['a trailing comment', () => raw('update odd set qty = $1 -- and $2;'.replace(';', ''), 4)],
        ['a dollar in a name and in a literal', () => raw(`select $1 as "a$1", '$2' as b, $$ $3 $$ as c`, 'v')],
        ['no parameters at all', () => raw('select count(*) from odd')],
        ['a read of no columns', () => raw('select from odd')],
        ['a read into a table of its own', () => raw('select 1 as one into temp mine')],
        ['half a surrogate pair', () => raw('select $1 as v', 'a\ud800b')],
        ['a whole row in a column', () => raw(`select row(1, 'a "b"', null, '') as r, o from odd o where n = $1`, 1)],
    ])('%s', async (_what, work) => {
        const { alone, once } = await both(work())
        expect(alone, 'the control ran').toHaveProperty('rows')
        expect(once).toEqual(alone)
    })

    test.each<[string, string, () => (trx: Transaction<DB>) => Promise<QueryResult<unknown>>]>([
        [
            'a duplicate',
            '23505',
            () => raw('insert into odd (tenant_id, n, code) values ($1, $2, $3)', harbor.id, 7, 'one'),
        ],
        ['a failed CHECK', '23514', () => raw('update odd set qty = $1', 0)],
        [
            'a missing value',
            '23502',
            () => raw('insert into odd (tenant_id, n, needed) values ($1, $2, $3)', harbor.id, 7, null),
        ],
        [
            'a foreign key',
            '23503',
            () => raw('insert into odd (tenant_id, n, docket) values ($1, $2, $3)', harbor.id, 7, MADE),
        ],
        ['another tenant’s row', '42501', () => raw('insert into odd (tenant_id, n) values ($1, $2)', lakeside.id, 7)],
        ['a table it may not write', '42501', () => raw('update tenants set name = $1', 'x')],
        ['a delete it was not granted', '42501', () => raw('delete from odd where n = $1', 1)],
        ['a value of the wrong shape', '22P02', () => raw('select * from odd where tenant_id = $1', 'no-uuid')],
        ['a value too long', '22001', () => raw('insert into battery (id, vc) values ($1, $2)', 1, 'abcd')],
        ['a domain’s CHECK', '23514', () => raw('insert into battery (id, be) values ($1, $2)', 1, -1)],
        ['a division by zero', '22012', () => raw('select 1 / $1::int as n', 0)],
        ['no such column', '42703', () => raw('update odd set nope = $1', 1)],
        ['no such table', '42P01', () => raw('insert into nope values ($1)', 1)],
        ['bad syntax', '42601', () => raw('insert odd into values ($1)', 1)],
        ['a type it cannot infer', '42P18', () => raw('select pg_typeof($1), $1 is null', 1)],
    ])('%s fails alike', async (_what, code, work) => {
        const { alone, once } = await both(work())
        expect(alone).toMatchObject({ code })
        expect(once).toEqual(alone)
    })

    test('every value comes back as pg gives it, written and read', async () => {
        const columns = 'id, i8, num, f8, d, ts, tz, b, u, j, js, ok, ip, c4, vc, txt, ta, ia, be, ti'
        const values = [
            ...[1, '9007199254740993', '1.10', 1.5e300, '2026-02-29'.replace('29', '28'), '2026-01-02 03:04:05.123456'],
            ...[
                '2026-01-02T03:04:05.123456Z',
                Buffer.from([0, 255, 34, 92]),
                MADE,
                { a: '"\\', b: [1, null] },
                '{"z" : 1}',
            ],
            ...[false, '10.0.0.1', 'ab', 'abc', '(a,"b\\c")\n,', ['x', null, 'a "q"\\', ''], [1, 2], 5, 'flood tide'],
        ]
        const holes = values.map((_, i) => `$${i + 1}`).join(', ')
        const text = `insert into battery (${columns}) values (${holes}) returning *`
        const { alone, once } = await both(raw(text, ...values))
        expect(alone).toMatchObject({ rows: [{ i8: '9007199254740993', num: '1.10', ok: false, vc: 'abc' }] })
        expect(once).toEqual(alone)
        const nulls = await both(raw(text, 2, ...values.slice(1).map(() => null)))
        expect(nulls.once).toEqual(nulls.alone)
        const empty = await both(
            raw(`select ''::text as a, null::text as b, '{}'::text[] as c, ' ' as d, 'NaN'::float8 as e`),
        )
        expect(empty.once).toEqual(empty.alone)
    })

    test('a trigger and a definer function see the role, the login and the tenant they see today', async () => {
        const seen = async (trx: Transaction<DB>) => {
            await raw('update dockets set label = $1 where id = $2', 'n', FIRST)(trx)
            return raw('select who, session, tenant, depth, definer from seen')(trx)
        }
        const { alone, once } = await both(seen)
        expect(alone).toMatchObject({ rows: [{ who: 'app_user', session: LOGIN.user, tenant: harbor.id, depth: 1 }] })
        expect(once).toEqual(alone)
    })

    test('time, visibility and the row’s own transaction are what they are for a statement alone', async () => {
        const probe = async (trx: Transaction<DB>) => {
            const first = await raw('select now()::text as t, clock_timestamp()::text as c')(trx)
            const { t, c } = first.rows[0] as { t: string; c: string }
            await raw('insert into odd (tenant_id, n) values ($1, $2)', harbor.id, 50)(trx)
            return raw(
                `select now() = $1::timestamptz as same_now, clock_timestamp() > $2::timestamptz as later,
                    xmin::text = pg_current_xact_id()::xid::text as mine, n from odd where n = $3`,
                ...[t, c, 50],
            )(trx)
        }
        const { alone, once } = await both(probe as never)
        expect(alone).toMatchObject({ rows: [{ same_now: true, later: true, mine: true, n: 50 }] })
        expect(once).toEqual(alone)
    })

    test('a failed statement aborts the transaction, and a savepoint recovers one', async () => {
        await expect(
            spikeTenant(spike, harbor.id, async (trx) => {
                await raw('update odd set qty = $1', 0)(trx).catch(() => undefined)
                await raw('select 1 as one')(trx)
            }),
        ).rejects.toThrow(/current transaction is aborted/)
        await spikeTenant(spike, harbor.id, async (trx) => {
            await raw('savepoint s')(trx)
            await raw('update odd set qty = $1', 0)(trx).catch(() => undefined)
            await raw('rollback to s')(trx)
            await raw('update odd set qty = $1', 77)(trx)
        })
        const { rows } = await sql`SELECT qty FROM odd ORDER BY n`.execute(owner)
        expect(rows).toEqual([{ qty: 77 }, { qty: 2 }])
    })

    test('nothing is left prepared, after a success or after a failure', async () => {
        const left = async (work: (trx: Transaction<DB>) => Promise<unknown>) => {
            const kept = new RdsDataEmulator(server.urlFor(DATABASE, LOGIN), {
                resetConnections: false,
                maxConnections: 1,
            })
            await spikeTenant((command) => kept.send(command), harbor.id, work).catch(() => undefined)
            const { records } = (await kept.send(
                new ExecuteStatementCommand({
                    ...{ ...EMULATED_ARNS, database: DATABASE },
                    sql: `select (select count(*) from pg_prepared_statements where name like 'sssb%')::text || ' ' || current_user`,
                }),
            )) as ExecuteStatementCommandOutput
            await kept.close()
            return records![0]![0]!.stringValue
        }
        const clean = `0 ${LOGIN.user}`
        expect(await left(raw('update odd set qty = $1', 3))).toBe(clean)
        expect(await left(raw('update odd set qty = $1', 0)), 'fails as it runs').toBe(clean)
        expect(await left(raw('update odd set nope = $1', 0)), 'fails to prepare').toBe(clean)
    })
})

describe('the scope travels with every statement', () => {
    test('a transaction of three statements is five calls, where it was six and three describes', async () => {
        sent.length = 0
        await spikeTenant(spike, harbor.id, async (trx) => {
            await raw('update odd set qty = $1', 3)(trx)
            await raw('update odd set qty = $1 where n = $2', 4, 1)(trx)
            await raw('select 1 as one')(trx)
        })
        expect(sent).toEqual(['Begin Command', 'run', 'run', 'run', 'Commit Command'])
    })

    test('the whole transaction keeps it, to its commit', async () => {
        await sql`CREATE FUNCTION at_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            INSERT INTO seen (who, tenant, depth) VALUES (current_user, current_setting('app.current_tenant'), 99); RETURN NULL;
        END $$`.execute(owner)
        await sql`CREATE CONSTRAINT TRIGGER late AFTER UPDATE ON odd DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
            EXECUTE FUNCTION at_commit()`.execute(owner)
        await spikeTenant(spike, harbor.id, (trx) => raw('update odd set qty = $1', 6)(trx))
        const { rows } = await sql<{
            who: string
            tenant: string
        }>`SELECT who, tenant FROM seen WHERE depth = 99`.execute(owner)
        expect(rows).toEqual([{ who: 'app_user', tenant: harbor.id }])
        await sql`DROP TRIGGER late ON odd`.execute(owner)
    })

    test('nothing runs that is not scoped', async () => {
        const count = 'select count(*)::text as n from odd'
        const { records } = await call(harbor.id, count)
        expect(records![0]![1]!.stringValue).toBe('(1)')
        // No tenant named: refused, though the login may run the text itself.
        await expect(call(null, count)).rejects.toThrow(/names no tenant/)
        // No tenant is no rows, and a tenant that is no uuid fails, as in `withTenant`.
        expect((await call('', count)).records![0]![1]!.stringValue).toBe('(0)')
        await expect(call('nobody', count)).rejects.toThrow(/invalid input syntax for type uuid/)
    })

    test('a login that may not become app_user runs nothing', async () => {
        await sql`CREATE ROLE sssb_spike_other LOGIN PASSWORD 'other'`.execute(owner)
        const other = new RdsDataEmulator(server.urlFor(DATABASE, { user: 'sssb_spike_other', password: 'other' }))
        try {
            const send: Send = (command) => other.send(command)
            await expect(spikeTenant(send, harbor.id, raw('select 1 as one'))).rejects.toThrow(
                /permission denied to set role/,
            )
        } finally {
            await other.close()
            await sql`DROP ROLE sssb_spike_other`.execute(owner)
        }
    })
})

describe('what someone who can put SQL in a statement gains from it', () => {
    const nested = `(select count(*) from public.sssb_spike_run(null, '["delete from dockets"]', '[]'))`

    test('nothing: a call inside a statement is refused, whether the statement went through it or alone', async () => {
        for (const how of ['alone', 'once'] as const) {
            const { [how]: outcome } = await both(raw(`select ${nested} as n`))
            expect(outcome, how).toMatchObject({
                code: '42501',
                message: expect.stringContaining('by the driver alone'),
            })
        }
    })

    test('nor can the text hide where it is called from', async () => {
        const attempts = [
            // Opens as the driver's call does, inside what the driver sent.
            `${CALL}null, '["delete from dockets"]', '[]')`,
            `select x from (select 1 as x) a where ${nested} > 0`,
            `with s as materialized (select set_config('role', 'none', true) as r) select ${nested}, r from s`,
            `select query_to_xml('select ${nested.replaceAll("'", "''")}', true, true, '')`,
        ]
        for (const attempt of attempts) {
            const { once } = await both(raw(attempt))
            expect(once, attempt).toMatchObject({
                code: '42501',
                message: expect.stringContaining('by the driver alone'),
            })
        }
        expect(await owner.selectFrom('dockets').select('id').execute()).toHaveLength(2)
    })

    test('the control: without the guard, a read deletes', async () => {
        await sql
            .raw(
                `CREATE FUNCTION public.unguarded(p text) RETURNS int8 LANGUAGE plpgsql AS $$ DECLARE n int8; BEGIN
                    EXECUTE p; GET DIAGNOSTICS n = ROW_COUNT; RETURN n; END $$`,
            )
            .execute(owner)
        const { alone } = await both(raw(`select public.unguarded('delete from dockets') as n`))
        expect(alone).toEqual({ rows: [{ n: '1' }] })
        await sql`DROP FUNCTION public.unguarded(text)`.execute(owner)
    })

    test('nor in a parallel worker, nor through a view or a function of the app’s, nor as the login', async () => {
        await sql.raw(`CREATE VIEW a_view AS SELECT ${nested} AS n`).execute(owner)
        await sql.raw(`CREATE FUNCTION a_function() RETURNS int8 LANGUAGE sql AS $$ SELECT ${nested} $$`).execute(owner)
        await sql`GRANT SELECT ON a_view TO app_user`.execute(owner)
        const quoted = nested.replaceAll("'", "''")
        // The whole of a query of its own, opening as the driver's call does: all a worker would see.
        const direct = `${CALL}'${harbor.id}', '["delete from dockets"]', '[]')`
        const attempts = [
            'select * from a_view',
            'select a_function()',
            `select set_config('debug_parallel_query', 'on', true), query_to_xml('select ${quoted}', true, true, '')`,
            `select set_config('debug_parallel_query', 'on', true),
                query_to_xml('${direct.replaceAll("'", "''")}', true, true, '')`,
            `select set_config('role', session_user, true), query_to_xml('select ${quoted}', true, true, '')`,
        ]
        for (const attempt of attempts) {
            const { alone, once } = await both(raw(attempt))
            for (const outcome of [alone, once]) {
                expect(outcome, attempt).toMatchObject({ message: expect.stringContaining('by the driver alone') })
            }
        }
        await sql`DROP VIEW a_view`.execute(owner)
        await sql`DROP FUNCTION a_function()`.execute(owner)
    })

    test('a statement that takes the login’s role keeps it for no call after its own', async () => {
        const who = 'select current_user::text as who, (select count(*) from odd) as n'
        for (const role of ["'none'", 'session_user']) {
            const rows = await spikeTenant(spike, harbor.id, async (trx) => {
                await raw(`select set_config('role', ${role}, true)`)(trx)
                return (await raw(who)(trx)).rows
            })
            expect(rows, role).toEqual([{ who: 'app_user', n: '1' }])
        }
    })

    test('a role of the app’s own, which app_user may take, is kept', async () => {
        await sql`CREATE ROLE sssb_spike_clerk NOLOGIN`.execute(owner)
        await sql`GRANT sssb_spike_clerk TO app_user`.execute(owner)
        const { alone, once } = await both(async (trx) => {
            await raw("select set_config('role', 'sssb_spike_clerk', true)")(trx)
            return raw('select current_user::text as who')(trx)
        })
        expect(alone).toEqual({ rows: [{ who: 'sssb_spike_clerk' }] })
        expect(once).toEqual(alone)
        await sql`DROP ROLE sssb_spike_clerk`.execute(owner)
    })

    test('a placeholder the driver reads inside a literal is refused, not written into it', async () => {
        // The one gap its lexer names: a comment between the halves of a string constant.
        const { alone, once } = await both(raw(`select E'a' -- c\n'\\' $1' as v`))
        expect(alone).toEqual({ rows: [{ v: "a' $1" }] })
        expect(once).toMatchObject({
            message: expect.stringContaining('a placeholder was read where Postgres has none'),
        })
    })

    test('a second statement in the text is refused', async () => {
        await expect(call(harbor.id, 'select 1; delete from dockets')).rejects.toThrow(/takes one statement/)
        // A semicolon that is only a letter in a literal goes plain, with the same answer.
        const { alone, once } = await both(raw(`select ';' as a`))
        expect(once).toEqual(alone)
    })
})

describe('whatever becomes of a call', () => {
    /** Says who ran it and for whom. The second and the fifth hold a semicolon, so they go plain. */
    const said = (n: number, extra = '') =>
        `insert into seen (n, who, tenant) values (${1000 + n}, current_user, current_setting('app.current_tenant', true))
         returning who || ' ' || tenant || '${extra}' as said`
    const ORDERS = {
        'a statement first': [
            said(1),
            said(2, ';'),
            'savepoint s',
            said(3),
            'rollback to s',
            said(4),
            said(5, ';'),
            said(6),
        ],
        // The scope must not be made inside it.
        'a savepoint first': ['savepoint s', said(1), 'rollback to s', said(2, ';'), said(3)],
    }

    const FAULTS: Record<
        string,
        (command: ExecuteStatementCommand, answer: () => Promise<unknown>) => Promise<unknown>
    > = {
        'was throttled, and never ran': async () => {
            throw Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' })
        },
        'ran, and its answer was lost': async (_command, answer) => {
            await answer()
            throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
        },
        'was sent twice': async (_command, answer) => {
            await answer()
            return answer()
        },
        'found its transaction ended': async ({ input: { transactionId } }, answer) => {
            await emulator.send(new RollbackTransactionCommand({ ...EMULATED_ARNS, transactionId }))
            return answer()
        },
    }

    const cases = Object.keys(ORDERS).flatMap((order) =>
        // Every call of the longer order, the scope's own included; a fault past the last is none at all.
        Object.keys(FAULTS).flatMap((fault) => Array.from({ length: 10 }, (_, i) => [order, i + 1, fault] as const)),
    )
    test.each(cases)('%s, call %i %s: nothing ran outside the tenant', async (order, at, fault) => {
        const heard: string[] = []
        let calls = 0
        const send: Send = async (command) => {
            if (!(command instanceof ExecuteStatementCommand)) return emulator.send(command)
            // Heard even where the driver is not told: what counts is what Postgres ran.
            const answer = async () => {
                const out = (await emulator.send(command)) as ExecuteStatementCommandOutput
                const text = JSON.stringify(out.records ?? [])
                for (const [, who] of text.matchAll(/([a-z_]+ [0-9a-f-]{36}|[a-z_]+ (?=;|"))/g)) heard.push(who!.trim())
                return out
            }
            calls += 1
            return calls === at ? FAULTS[fault]!(command, answer) : answer()
        }
        const before = await owner
            .selectFrom('seen' as never)
            .selectAll()
            .execute()
        let committed = true
        await spikeTenant(send, harbor.id, async (trx) => {
            // An app that catches every error and goes on.
            for (const step of ORDERS[order as keyof typeof ORDERS]) await raw(step)(trx).catch(() => undefined)
        }).catch(() => (committed = false))
        // A transaction that had ended before anything ran has nobody to hear from.
        const silent = fault === 'found its transaction ended' && at <= 3
        if (!silent) expect(heard.length).toBeGreaterThan(0)
        expect(heard.filter((who) => who !== `app_user ${harbor.id}`)).toEqual([])
        const kept =
            (
                await owner
                    .selectFrom('seen' as never)
                    .selectAll()
                    .execute()
            ).length - before.length
        if (!committed) expect(kept).toBe(0)
        await sql`DELETE FROM seen WHERE n > 1000`.execute(owner)
    })
})

describe('where the function will not answer', () => {
    test('something else in current_query(): the port makes today’s calls, with today’s answers', async () => {
        const texts: string[] = []
        // As if the Data API put something of its own before the text it was sent.
        const send: Send = (command) => {
            if (!(command instanceof ExecuteStatementCommand)) return emulator.send(command)
            texts.push(command.input.sql!)
            return emulator.send(
                new ExecuteStatementCommand({ ...command.input, sql: `/* theirs */ ${command.input.sql!}` }),
            )
        }
        const real = createRealDataApiDb({
            ...{ ...EMULATED_ARNS, secretArn: 'spike-theirs', database: DATABASE, client: { send } },
        })
        const port = spikePort(real, send)
        const work = raw('update odd set qty = $1 where n = $2 returning n, qty', 12, 1)
        for (let i = 0; i < 2; i++) {
            expect((await port.withTenant(harbor.id, work)).rows).toEqual([{ n: 1, qty: 12 }])
        }
        expect(
            texts.filter((text) => text.startsWith(CALL)),
            'asked once, and never relied on',
        ).toHaveLength(1)
        await expect(port.withTenant(harbor.id, raw('update odd set qty = $1', 0))).rejects.toMatchObject({
            code: '23514',
        })
    })

    test('no such function: the same', async () => {
        const send: Send = (command) => {
            if (!(command instanceof ExecuteStatementCommand)) return emulator.send(command)
            const statement = command.input.sql!.replace('sssb_spike_run', 'sssb_not_there')
            return emulator.send(new ExecuteStatementCommand({ ...command.input, sql: statement }))
        }
        const real = createRealDataApiDb({
            ...{ ...EMULATED_ARNS, secretArn: 'spike-none', database: DATABASE, client: { send } },
        })
        const { rows } = await spikePort(real, send).withTenant(harbor.id, raw('select count(*) as n from odd'))
        expect(rows).toEqual([{ n: '1' }])
    })

    test('the question a live cluster has to answer', async () => {
        const asked = await emulator.send(
            new ExecuteStatementCommand({
                ...{ ...EMULATED_ARNS, database: DATABASE, includeResultMetadata: true },
                sql: LIVE_QUESTION,
                parameters: [toSqlParameter(1, 'x')].map((p) => ({ ...p, name: 'p' })),
            }),
        )
        const { records } = asked as ExecuteStatementCommandOutput
        expect(records![0]![0]).toEqual({ booleanValue: true })
        expect(records![0]![1]!.stringValue).toMatch(/^SELECT starts_with\(/)
    })
})

test('the kit’s own work runs through it', async () => {
    const db = {
        ...viaPg,
        withTenant: <T>(id: string, fn: (trx: Transaction<DB>) => Promise<T>) => spikeTenant(spike, id, fn),
    }
    const { id } = await createEndpoint(db, {
        ...{
            tenantId: harbor.id,
            orgId: harbor.org,
            url: 'https://depot.example.test/in',
            eventKinds: ['docket.filed'],
        },
        ...{ secret: 'whsec_spike', createdBy: 'user_ana' },
    })
    const queued = await db.withTenant(harbor.id, async (trx) => {
        const actor = { orgId: harbor.org, actorUserId: 'user_ana' }
        await recordAuditEventIn(db, trx, { ...actor, action: 'docket.filed', subjectType: 'Docket' } as never)
        expect(await revokePersonalTokensIn(db, trx, { personId: 'user_ana', code: 'gone', by: actor })).toBe(0)
        return enqueueWebhookEventIn(db, trx, {
            ...{ orgId: harbor.org, kind: 'docket.filed', payload: { docketId: '1', label: 'l', orgId: harbor.org } },
        })
    })
    expect(queued).toBe(1)
    await owner.deleteFrom('webhook_endpoints').where('id', '=', id).execute()
})

test('what it costs Postgres, beside the statement alone', async () => {
    const median = (times: number[]) => times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!.toFixed(3)
    const pool = createRealDb(server.urlFor(DATABASE, LOGIN), CONTRACT_SSL).getDb()
    const wide = Array.from({ length: 200 }, (_, i) => i)
    const holes = wide.map(
        (i) => `($${i * 4 + 1}::int4, $${i * 4 + 2}::text, $${i * 4 + 3}::text, $${i * 4 + 4}::jsonb)`,
    )
    const cases: Record<string, [string, unknown[]]> = {
        'an update by id': ['update odd set qty = $1::int4 where n = $2::int4', [1, 1]],
        'an insert of 200 rows, 800 values': [
            `insert into battery (id, txt, vc, j) values ${holes.join(', ')}`,
            wide.flatMap((i) => [i + 100, 'text', 'abc', '{"a": 1}']),
        ],
        'a read of 200 rows': [
            'select * from generate_series(1, $1::int4) g, dockets where id = $2::uuid',
            [200, FIRST],
        ],
    }
    const report: string[] = []
    for (const [name, [text, parameters]] of Object.entries(cases)) {
        const times = { alone: [] as number[], once: [] as number[] }
        for (let i = 0; i < 150; i++) {
            await runWithTenant(pool, harbor.id, async (trx) => {
                for (const how of i % 2 ? (['alone', 'once'] as const) : (['once', 'alone'] as const)) {
                    await sql.raw('savepoint s').execute(trx)
                    const texts = JSON.stringify(parameters.map(String))
                    const from = performance.now()
                    if (how === 'alone') await trx.executeQuery(CompiledQuery.raw(text, parameters))
                    else
                        await trx.executeQuery(
                            CompiledQuery.raw(`${CALL}$1, $2, $3)`, [harbor.id, JSON.stringify(partsOf(text)), texts]),
                        )
                    times[how].push(performance.now() - from)
                    await sql.raw('rollback to s').execute(trx)
                }
            })
        }
        report.push(`${name}: alone ${median(times.alone)} ms, in one call ${median(times.once)} ms`)
    }
    await pool.destroy()
    if (process.env['SPIKE_OUT']) writeFileSync(process.env['SPIKE_OUT'], report.join('\n'))
    console.info(`the function's own cost (p50 of 150, pg over a loopback):\n${report.join('\n')}`)
}, 60_000)

describe('what a building slice must hold', () => {
    test('a rollback to a savepoint takes a scope made after it back, and the next call takes its own', async () => {
        // What Postgres does: a `SET LOCAL` made inside a savepoint ends with its rollback, the role included.
        const { transactionId } = (await emulator.send(
            new BeginTransactionCommand({ ...EMULATED_ARNS, database: DATABASE }),
        )) as { transactionId: string }
        const send = (statement: string) =>
            emulator.send(
                new ExecuteStatementCommand({ ...EMULATED_ARNS, database: DATABASE, transactionId, sql: statement }),
            ) as Promise<ExecuteStatementCommandOutput>
        const who = async () => (await send('select current_user::text as who')).records![0]![0]!.stringValue
        await send('savepoint s')
        await call(harbor.id, 'select 1 as one', transactionId)
        expect(await who()).toBe('app_user')
        await send('rollback to s')
        // A statement sent plain from here on would run as the login, which is why the driver scopes before a savepoint.
        expect(await who()).toBe(LOGIN.user)
        const { records } = await call(harbor.id, 'select current_user::text as who', transactionId)
        expect(records![0]![1]!.stringValue).toBe('(app_user)')
        await emulator.send(new RollbackTransactionCommand({ ...EMULATED_ARNS, transactionId }))
    })

    test('a text longer than the Data API takes runs, since it travels as a parameter', async () => {
        const { alone, once } = await both(raw(`select length('${'x'.repeat(70_000)}') as n`))
        expect(alone).toEqual({ rows: [{ n: 70_000 }] })
        expect(once).toEqual(alone)
    })

    test('a MERGE counts what it changed', async () => {
        const { alone, once } = await both(
            raw(
                `merge into odd using (values ($1::int, $2::int), ($3, $2)) as s (n, qty) on odd.n = s.n
                 when matched then update set qty = s.qty when not matched then insert (tenant_id, n) values ($4, s.n)`,
                ...[1, 9, 77, harbor.id],
            ),
        )
        expect(alone).toEqual({ rows: [], affected: '2' })
        expect(once).toEqual(alone)
    })

    test('the one difference found: the count of a write that opens with WITH and returns rows', async () => {
        const { alone, once } = await both(
            raw('with s as (select 9 as n) insert into odd (tenant_id, n) select $1, n from s returning n', harbor.id),
        )
        expect(alone).toEqual({ rows: [{ n: 9 }], affected: '1' })
        expect(once).toEqual({ rows: [{ n: 9 }] })
    })

    test('a transaction of one statement could be one call, with no begin and no commit', async () => {
        await call(harbor.id, 'update odd set qty = 41')
        const { rows } = await sql<{ n: number; qty: number }>`SELECT n, qty FROM odd ORDER BY n`.execute(owner)
        expect(rows, 'saved, and in its own tenant alone').toEqual([
            { n: 1, qty: 41 },
            { n: 2, qty: 2 },
        ])
        await expect(call(harbor.id, 'update odd set qty = 0')).rejects.toThrow(/violates check constraint/)
    })

    test('SSSB’s own check on functions that run past row-level security has nothing to say of it', async () => {
        const database = 'sssb_one_call_writes_clean'
        await server.recreateDatabase(database)
        const port = createRealDb(server.urlFor(database), CONTRACT_SSL)
        try {
            await port.migrateToLatest()
            await sql.raw(CREATE_RUN).execute(port.getDb())
            await proveRlsCoverage(port.getDb(), expect, {} as never)
        } finally {
            await port.getDb().destroy()
        }
    })
})

/**
 * An adopter's change to one record, by the shape safeinsights/sssb#1369 gives: 19 statements, of which the auth port's
 * read, four in three read-only blocks, and fourteen in three ordinary ones, an audit row among them.
 */
describe('an adopter’s change to one record, in calls', () => {
    const change = async (db: DbPort) => {
        await db
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where((eb) => eb('slug', '=', textValue(eb, 'harbor')))
            .execute()
        const reads = (n: number) =>
            db.withTenant(
                harbor.id,
                async (trx) => {
                    for (let i = 0; i < n; i++)
                        await raw(`select ${i} as i, label from dockets where id = $1`, FIRST)(trx)
                },
                { readOnly: true },
            )
        const writes = (from: number, n: number, audited = false) =>
            db.withTenant(harbor.id, async (trx) => {
                for (let i = from; i < from + n; i++) {
                    await raw(`update dockets set label = $1 where id = $2 and ${i} = ${i}`, 'l', FIRST)(trx)
                }
                if (audited) {
                    await recordAuditEventIn(db, trx, {
                        ...{
                            orgId: harbor.org,
                            actorUserId: 'user_ana',
                            action: 'docket.filed',
                            subjectType: 'Docket',
                        },
                    } as never)
                }
            })
        await reads(1)
        await writes(0, 5)
        await reads(1)
        await writes(5, 5)
        await reads(2)
        await writes(10, 3, true)
    }

    test('today, and with each half', async () => {
        const counted: Record<string, string> = {}
        for (const how of ['today', 'described and run in one', 'and the scope with the first'] as const) {
            let calls = 0
            const send: Send = (command) => {
                calls += 1
                return emulator.send(command)
            }
            const real = createRealDataApiDb({
                ...{ ...EMULATED_ARNS, secretArn: `spike-${how}`, database: DATABASE, client: { send } },
            })
            const port: DbPort =
                how === 'today'
                    ? real
                    : {
                          ...real,
                          withTenant: (id, fn, work) =>
                              work?.readOnly
                                  ? real.withTenant(id, fn, work)
                                  : spikeTenant(send, id, async (trx) => {
                                        // Alone, the scope is a call of its own: any statement that does nothing else.
                                        if (how === 'described and run in one') await raw('select 1 as scope')(trx)
                                        return fn(trx)
                                    }),
                      }
            await change(port)
            const cold = calls
            calls = 0
            await change(port)
            counted[how] = `${cold} cold, ${calls} warm`
        }
        expect(counted).toEqual({
            today: '42 cold, 28 warm',
            'described and run in one': '29 cold, 28 warm',
            'and the scope with the first': '26 cold, 25 warm',
        })
    })
})

test('how much more an answer weighs, of the 1 MiB one may be', async () => {
    const weigh = async (text: string) => {
        const size = async (send: (trx: Transaction<DB>) => Promise<unknown>, tenant: typeof spikeTenant | null) => {
            let bytes = 0
            const counting: Send = async (command) => {
                const out = (await emulator.send(command)) as { records?: unknown }
                if (out.records) bytes = Math.max(bytes, JSON.stringify(out.records).length)
                return out
            }
            if (tenant) await tenant(counting, harbor.id, send)
            else
                await createRealDataApiDb({
                    ...EMULATED_ARNS,
                    database: DATABASE,
                    client: { send: counting },
                }).withTenant(harbor.id, send)
            return bytes
        }
        const once = await size(raw(text), spikeTenant)
        const today = await size(raw(text), null)
        return (once / today).toFixed(2)
    }
    const ratios = {
        rows: await weigh('select id, tenant_id, label, created_at, n from dockets, generate_series(1, 500) n'),
        json: await weigh(`select g as n, jsonb_build_object('kind', 'x', 'note', 'words here', 'list', array[1, 2]) as j
            from generate_series(1, 500) g`),
        quotes: await weigh(`select repeat('"', 1000) as q from generate_series(1, 50)`),
    }
    if (process.env['SPIKE_OUT']) writeFileSync(`${process.env['SPIKE_OUT']}.size`, JSON.stringify(ratios))
    expect(Number(ratios.quotes)).toBeLessThan(2.2)
})
