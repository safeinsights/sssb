import { randomUUID } from 'node:crypto'
import {
    BeginTransactionCommand,
    CommitTransactionCommand,
    ExecuteStatementCommand,
    RollbackTransactionCommand,
    type BeginTransactionCommandOutput,
    type CommitTransactionCommandOutput,
    type ExecuteStatementCommandOutput,
    type Field,
} from '@aws-sdk/client-rds-data'
import {
    AbortedTransactionError,
    CompiledQuery,
    PostgresAdapter,
    sql,
    PostgresIntrospector,
    PostgresQueryCompiler,
    type DatabaseConnection,
    type ColumnMetadata,
    type DatabaseIntrospector,
    type DatabaseMetadataOptions,
    type Dialect,
    type Driver,
    type Kysely,
    type QueryResult,
    type SchemaMetadata,
    type TableMetadata,
    type TransactionSettings,
} from 'kysely'
import { DEFAULT_MIGRATION_LOCK_TABLE, DEFAULT_MIGRATION_TABLE } from 'kysely/migration'
import {
    castPlaceholder,
    commitOutcome,
    decodeRow,
    decodeText,
    describableSql,
    leadingKeyword,
    mayChangeSchema,
    setsApart,
    normalizeDatabaseError,
    RdsDataDatabaseError,
    RdsDataUnsupportedError,
    readParameters,
    rewritePlaceholders,
    toSqlParameter,
    unsupportedStatement,
} from './rds-data-codec'
import { measureDatabaseCall, type DatabaseCallKind } from '../../observability/request-timing-probe'
import { baseTypeNames } from '../../db/describe-sql'
import { DatabaseUnavailableError } from '../../ports/errors'
import { warnOpenTransaction } from '../open-transaction'
import { statedTypes } from './rds-data-casts'
import { RESUME_BUDGET_MS, ResumeWait, unavailable, unavailableReason, wasCancelledUnrun } from './rds-data-resume'

/** The four calls this dialect makes. `RDSDataClient` satisfies it, and so does the test emulator. */
export type RdsDataCommand =
    BeginTransactionCommand | CommitTransactionCommand | RollbackTransactionCommand | ExecuteStatementCommand

export interface RdsDataClientLike {
    /** `options.abortSignal` ends a request still in flight (the SDK's own option); the resume probes use it. */
    send(command: RdsDataCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown>
    destroy?(): void
}

export interface RdsDataDialectConfig {
    client: RdsDataClientLike
    /** The Aurora cluster's ARN (the Data API must be enabled on it). */
    resourceArn: string
    /** The Secrets Manager secret holding the database user's credentials. */
    secretArn: string
    database: string
    /** How long a SQL shape's inferred parameter types are trusted; `TYPE_CACHE_TTL_MS` when omitted. */
    typeCacheTtlMs?: number | undefined
    /**
     * How long one call waits for a paused cluster to resume, in milliseconds, counted from its first refusal or its
     * first wait; `RESUME_BUDGET_MS` when omitted, and 0 to fail at once. It bounds the wait, not the calls themselves.
     */
    resumeBudgetMs?: number | undefined
}

/**
 * Kysely over the Amazon RDS Data API: Postgres's adapter, compiler and introspector, with a driver that
 * speaks HTTPS to the Data API instead of the wire protocol to a socket. ADR-0002's addendum of
 * 2026-11-16 records why it exists (a Lambda outside any VPC, with no NAT, reaching Aurora) and why it is
 * written here rather than taken from the community `kysely-data-api`.
 *
 * A "connection" is a handle with an optional transaction id; there is no socket and nothing to pool.
 * Statements outside a transaction are independent HTTPS calls, each autocommitted, and the Data API
 * resets the session (`DISCARD ALL`) between them — so session state exists only inside a transaction,
 * which is the one place SSSB ever sets it (`runWithTenant`'s one statement setting `role` and
 * `app.current_tenant`, both with `set_config(…, true)`), or for the run of one function, which is how a read-only
 * `withTenant` needs no transaction (./rds-data-tenant-read.ts). What it cannot do fails loudly: streaming
 * (`RdsDataConnection.streamQuery` below), and (./rds-data-codec.ts, `unsupportedStatement`) transaction
 * control in SQL and session state outside a transaction (session-level advisory locks included — which is
 * why the migrator runs in one transaction, ./db-data-api.ts).
 *
 * AUTHORED — CUTOVER (`data-api`): proven against real Postgres through a strict emulator
 * (./rds-data-emulator.ts, `pnpm test:contract`); never run against the Data API itself.
 */
export class RdsDataDialect implements Dialect {
    private readonly config: RdsDataDialectConfig

    constructor(config: RdsDataDialectConfig) {
        this.config = config
    }

    createAdapter() {
        return new RdsDataPostgresAdapter()
    }
    createDriver(): Driver {
        return new RdsDataDriver(this.config)
    }
    createQueryCompiler() {
        return new PostgresQueryCompiler()
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- kysely's Dialect interface signature
    createIntrospector(db: Kysely<any>) {
        return new RdsDataIntrospector(db)
    }
}

/**
 * Kysely's Postgres introspector, with the one column the Data API cannot return cast to text. Kysely's `getTables`
 * selects `pg_class.relkind`, a one-byte `"char"`, which the Data API refuses whole ("The result contains the
 * unsupported data type "CHAR"", ./rds-data-emulator.ts's `REFUSED_RESULT_TYPES`), and its Migrator calls it before
 * anything else, to see whether its own tables exist. So this is Kysely 0.29's query and its reading of the rows, with
 * `relkind::text` for `relkind`; `getSchemas` reads only `nspname`, a `name`, and is Kysely's own. The contract suite
 * (./rds-data.contract.test.ts) holds it to Kysely's introspector on the same database, so an upgrade of Kysely that
 * changes what `getTables` returns fails there.
 */
export class RdsDataIntrospector implements DatabaseIntrospector {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- kysely's Dialect interface signature
    readonly #db: Kysely<any>
    readonly #postgres: PostgresIntrospector

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- kysely's Dialect interface signature
    constructor(db: Kysely<any>) {
        this.#db = db
        this.#postgres = new PostgresIntrospector(db)
    }

    getSchemas(): Promise<SchemaMetadata[]> {
        return this.#postgres.getSchemas()
    }

    async getTables(options: DatabaseMetadataOptions = { withInternalKyselyTables: false }): Promise<TableMetadata[]> {
        let query = this.#db
            .selectFrom('pg_catalog.pg_attribute as a')
            .innerJoin('pg_catalog.pg_class as c', 'a.attrelid', 'c.oid')
            .innerJoin('pg_catalog.pg_namespace as ns', 'c.relnamespace', 'ns.oid')
            .innerJoin('pg_catalog.pg_type as typ', 'a.atttypid', 'typ.oid')
            .innerJoin('pg_catalog.pg_namespace as dtns', 'typ.typnamespace', 'dtns.oid')
            .select([
                'a.attname as column',
                'a.attnotnull as not_null',
                'a.atthasdef as has_default',
                'c.relname as table',
                sql<string>`c.relkind::text`.as('table_type'),
                'ns.nspname as schema',
                'typ.typname as type',
                'dtns.nspname as type_schema',
                sql<string | null>`col_description(a.attrelid, a.attnum)`.as('column_description'),
                sql<
                    string | null
                >`pg_get_serial_sequence(quote_ident(ns.nspname) || '.' || quote_ident(c.relname), a.attname)`.as(
                    'auto_incrementing',
                ),
            ])
            .where('c.relkind', 'in', ['r', 'v', 'p', 'f'])
            .where('ns.nspname', '!~', '^pg_')
            .where('ns.nspname', '!=', 'information_schema')
            .where('ns.nspname', '!=', 'crdb_internal')
            .where(sql<boolean>`has_schema_privilege(ns.nspname, 'USAGE')`)
            .where('a.attnum', '>=', 0)
            .where('a.attisdropped', '!=', true)
            .orderBy('ns.nspname')
            .orderBy('c.relname')
            .orderBy('a.attnum')
            .$castTo<IntrospectedColumn>()
        if (!options.withInternalKyselyTables) {
            query = query
                .where('c.relname', '!=', DEFAULT_MIGRATION_TABLE)
                .where('c.relname', '!=', DEFAULT_MIGRATION_LOCK_TABLE)
        }
        const tables: TableMetadata[] = []
        const bySchema = new Map<string, Map<string, TableMetadata>>()
        for (const column of await query.execute()) {
            let schema = bySchema.get(column.schema)
            if (!schema) bySchema.set(column.schema, (schema = new Map()))
            let table = schema.get(column.table)
            if (!table) {
                table = Object.freeze({
                    columns: [],
                    isForeign: column.table_type === 'f',
                    isView: column.table_type === 'v',
                    name: column.table,
                    schema: column.schema,
                })
                schema.set(column.table, table)
                tables.push(table)
            }
            table.columns.push(
                // `comment` present and undefined on an uncommented column, as Kysely's is: the cast is
                // exactOptionalPropertyTypes', which Kysely's own type does not satisfy either.
                Object.freeze({
                    comment: column.column_description ?? undefined,
                    dataType: column.type,
                    dataTypeSchema: column.type_schema,
                    hasDefaultValue: column.has_default,
                    isAutoIncrementing: column.auto_incrementing !== null,
                    isNullable: !column.not_null,
                    name: column.column,
                } as ColumnMetadata),
            )
        }
        return tables
    }
}

interface IntrospectedColumn {
    column: string
    not_null: boolean
    has_default: boolean
    table: string
    table_type: string
    schema: string
    type: string
    type_schema: string
    column_description: string | null
    auto_incrementing: string | null
}

/** Kysely's own Postgres migration-lock id, so a `pg` migrator and a Data API one exclude each other. */
const MIGRATION_LOCK_ID = '3853314791062309107'

/**
 * Postgres's adapter with a TRANSACTION-scoped migration lock. Kysely's takes a session-level
 * `pg_advisory_lock` on `db.connection()`, outside the migration transaction — which on the Data API is a
 * separate autocommitted call whose lock the connection reset (`DISCARD ALL`) drops at once, so two
 * migrators would not exclude each other at all. Here the lock is `pg_advisory_xact_lock`, taken inside
 * the one transaction the migrations run in (./db-data-api.ts hands the Migrator a Transaction), and
 * released by its commit or rollback, so there is nothing to release by hand — and no unlock statement to
 * fail in an aborted transaction and replace the migration's own error.
 */
class RdsDataPostgresAdapter extends PostgresAdapter {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- kysely's DialectAdapter signature
    override async acquireMigrationLock(db: Kysely<any>): Promise<void> {
        // Outside a transaction a transaction-scoped lock autocommits and is gone at once, so a Migrator
        // handed the plain db (an adopter's own migrate-down script, say) would run unlocked. Refuse it.
        if (!db.isTransaction) {
            throw new RdsDataUnsupportedError(
                'run the Migrator inside one transaction on the Data API (the db port’s migrateToLatest does), or its lock is released at once',
            )
        }
        await lockMigrations(db)
    }

    override async releaseMigrationLock(): Promise<void> {}
}

/**
 * Takes the migration lock for the rest of the current transaction. ./db-data-api.ts calls it as the
 * migration transaction's FIRST statement, because Kysely creates its own bookkeeping tables before it
 * asks the adapter for the lock — and two migrators doing that inside two open transactions collide on
 * the catalog, which aborts the loser's transaction (Kysely's tolerance for that race assumes autocommit).
 * Advisory locks stack within a transaction, so the adapter taking it again is harmless.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Kysely or Transaction will do
export async function lockMigrations(db: Kysely<any>): Promise<void> {
    await sql`select pg_advisory_xact_lock(${sql.raw(MIGRATION_LOCK_ID)})`.execute(db)
}

/** How many SQL texts' parameter types are remembered before the cache starts over. */
const TYPE_CACHE_LIMIT = 2000

/**
 * How long a SQL shape's inferred types are trusted: five minutes. A cached type outlives a schema change
 * SILENTLY — a `date` column changed to `timestamptz` goes on receiving midnight through a warm cache,
 * where node-postgres stores the instant (ADR-0002's addendum of 2026-11-16 states the limit) — so the
 * cache must forget. Five minutes bounds that window to about the time a deploy's migration takes to
 * settle, and costs one call per shape per five minutes per warm process: for three hundred shapes all in
 * use, one a second. Shorter buys little and spends round trips on every request; longer leaves an
 * out-of-band migration's mismatch live, and since a describe became one call (safeinsights/sssb#1230) would save little.
 */
const TYPE_CACHE_TTL_MS = 5 * 60 * 1000

/** How long a database found without `public.sssb_describe` is taken to be without it, before it is asked again. */
const NO_DESCRIBER_TTL_MS = 5 * 60 * 1000

/**
 * How long without an answer from the database before it may have paused: Aurora's shortest auto-pause delay. It is
 * also as long as a type is remembered, so a statement that asked about its types used to open with a call that is safe
 * to send again whenever the cluster could be resuming; `opening` keeps that for one that has nothing to ask.
 */
const MAY_HAVE_PAUSED_MS = 5 * 60 * 1000

/** How long a call waits for another's answer to the same question before it asks for itself. */
const SHARED_WAIT_MS = 5000

/**
 * Asks whether the current role may call a function of `public`'s: answered, never refused, for one that is not there and for a
 * role with no USAGE on the schema, which `to_regprocedure` refuses to look in.
 */
function mayCall(signature: string): string {
    return `SELECT CASE WHEN has_schema_privilege(to_regnamespace('public'), 'USAGE') THEN has_function_privilege(to_regprocedure('${signature}'), 'EXECUTE') END IS TRUE AS present`
}

/** The one-call describe (migration 0047), whether the database has it and lets this role call it, and its answer when not. */
const DESCRIBE = 'SELECT public.sssb_describe(CAST(:kp1 AS text)) AS types'
const HAS_DESCRIBER = mayCall('public.sssb_describe(text)')
const NOT_CALLABLE =
    /function public\.sssb_describe\(text\) does not exist|permission denied for (?:function sssb_describe|schema public(?![\w$-]))|schema "public" does not exist/

/** A read of one tenant in one call (migration 0048), and what a database answers that has none, or not for this login. */
const TENANT_READ =
    'SELECT head, cells FROM public.sssb_tenant_read(CAST(:kp1 AS text), CAST(:kp2 AS text), CAST(:kp3 AS jsonb))'
const HAS_TENANT_READ = mayCall('public.sssb_tenant_read(text, text, jsonb)')
const NO_TENANT_READ =
    /function public\.sssb_tenant_read\(text, text, jsonb\) does not exist|permission denied for (?:function sssb_tenant_read|schema public(?![\w$-]))|schema "public" does not exist/

/**
 * The most its parameters may come to: their JSON's length, times their number. Each is read out of the whole of it, so this
 * is what they cost, about 1 ms a million (2026-12-27): 10 ms here, against about 100 for the three calls it saves.
 */
const TENANT_READ_PARAMETERS = 10_000_000

/** What the function takes: a statement that PREPARE takes and that returns columns, with no semicolon in it. */
const tenantReadTakes = (sql: string): boolean =>
    !sql.includes(';') &&
    ['select', 'with', 'values', 'table'].includes(leadingKeyword(sql)) &&
    // Kysely's `selectFrom('t')` with nothing selected: rows of no columns.
    !/^\s*select\s+from\b/i.test(sql)

/** Why a tenant's read is to be made in a transaction, when a call failed first. */
export interface NotInOneCall {
    readonly failed?: Error
}

/** What a call is for: as the timing line has it, but for a tenant's read, which only this driver tells apart. */
type CallKind = DatabaseCallKind | 'read'

interface DescriberSeen {
    readonly present: boolean
    readonly at: number
}

/** What the drivers of this process have learned of one database. */
interface DatabaseMemory {
    /** The types of each SQL text's parameters, and when they were read. */
    readonly types: Map<string, { readonly types: readonly string[]; readonly at: number }>
    /** The describes in flight outside any transaction, by SQL text; and the opening call, under `HAS_DESCRIBER`. */
    readonly asking: Map<string, Promise<unknown>>
    /**
     * Whether `public.sssb_describe` is there to call, as last seen by the login outside a transaction, and by whatever role
     * a transaction had switched to. Two answers, since the role may lack a grant the login needs none of. `refusedInside`:
     * a role of a transaction's was once refused it, so no other role's answer will do for one again.
     */
    readonly describer: { outside?: DescriberSeen; inside?: DescriberSeen; refusedInside?: boolean }
    /** When `public.sssb_tenant_read` was last found missing, or not this login's to call. */
    noTenantReadAt?: number
    /** When the database last answered a call. */
    answeredAt: number
}

/**
 * Each database's memory, kept on `globalThis` and not in this module: a server build may hold two copies of it, one for
 * pages and one for route handlers (safeinsights/sssb#1252), and each would ask for every type again. Change the key's version
 * with the shape. It holds SQL texts and type names, never a value, a session's or a tenant's.
 */
const MEMORIES = Symbol.for('sssb:data-api-describe:v2')

const memories = (): Map<string, DatabaseMemory> =>
    ((globalThis as { [MEMORIES]?: Map<string, DatabaseMemory> })[MEMORIES] ??= new Map())

function emptyMemory(answeredAt: number): DatabaseMemory {
    return { types: new Map(), asking: new Map(), describer: {}, answeredAt }
}

class RdsDataDriver implements Driver {
    /** This driver's database, as `MEMORIES` keeps it. */
    readonly #database: string

    /** Transactions in which a statement has run, so their sessions have existed. */
    readonly #usedTransactions = new Set<string>()
    readonly #resume: ResumeWait

    private readonly config: RdsDataDialectConfig

    constructor(config: RdsDataDialectConfig) {
        this.config = config
        const { client, resourceArn, secretArn, database } = config
        this.#database = JSON.stringify([resourceArn, secretArn, database])
        this.#resume = new ResumeWait((abortSignal) =>
            client.send(new ExecuteStatementCommand({ resourceArn, secretArn, database, sql: 'SELECT 1' }), {
                abortSignal,
            }),
        )
    }

    /** Looked up at each use: `forget` puts another in its place. */
    private get memory(): DatabaseMemory {
        const kept = memories().get(this.#database)
        if (kept) return kept
        const memory = emptyMemory(-Infinity)
        memories().set(this.#database, memory)
        return memory
    }

    /**
     * Starts the database's memory over, once its schema may have changed under it. What is in flight still answers whoever
     * asked, and is kept only in the memory they asked under, which nobody reads any more.
     */
    private forget(): void {
        memories().set(this.#database, emptyMemory(this.memory.answeredAt))
    }

    private get resumeBudgetMs(): number {
        return this.config.resumeBudgetMs ?? RESUME_BUDGET_MS
    }

    async init(): Promise<void> {}

    async acquireConnection(): Promise<DatabaseConnection> {
        return new RdsDataConnection(this)
    }

    /**
     * Rolls back a transaction still open when its connection comes back (../open-transaction.ts says how one is): left
     * alone, it would hold its locks for the three idle minutes. A commit that was answered and every rollback sent, failed
     * or not, have cleared the id by now, so none of them costs a call here. It never throws: Kysely releases in a
     * `finally`, where an error would replace the work's own.
     */
    async releaseConnection(connection: DatabaseConnection): Promise<void> {
        if (!asConnection(connection).transactionId) return
        try {
            await this.rollbackTransaction(connection)
            warnOpenTransaction('the transaction was rolled back')
        } catch (error) {
            const why = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
            warnOpenTransaction(`its rollback was sent, and failed (${why})`)
        }
    }

    async beginTransaction(connection: DatabaseConnection, settings: TransactionSettings): Promise<void> {
        const conn = asConnection(connection)
        if (conn.transactionId) throw new RdsDataUnsupportedError('a transaction is already open on this connection')
        const { resourceArn, secretArn, database } = this.config
        const begun = (await this.call(
            new BeginTransactionCommand({ resourceArn, secretArn, database }),
        )) as BeginTransactionCommandOutput
        if (!begun.transactionId) throw new Error('RDS Data API: BeginTransaction returned no transaction id')
        conn.transactionId = begun.transactionId
        conn.failed = false
        conn.ownTypes = undefined
        conn.changedSchema = false
        // BeginTransaction takes no isolation level or access mode; Postgres accepts them as the
        // transaction's first statement instead. If that fails, Kysely never learns the transaction began
        // and will not roll it back — so this does, rather than strand it for the three idle minutes.
        const modes = [
            settings.isolationLevel ? `isolation level ${settings.isolationLevel}` : '',
            settings.accessMode ?? '',
        ].filter(Boolean)
        if (modes.length > 0) {
            try {
                await conn.executeQuery(CompiledQuery.raw(`set transaction ${modes.join(' ')}`))
            } catch (error) {
                await this.rollbackTransaction(conn).catch(() => undefined)
                throw error
            }
        }
    }

    /**
     * A commit can fail — a deferred constraint, a serialization failure, a transaction the Data API
     * already timed out — and Kysely then calls rollbackTransaction. Whatever that call does must not
     * replace the commit's own error, whose `code` callers act on. Two defences, either one sufficient:
     * the id is cleared only after a successful commit (so the rollback finds the transaction, and a
     * "gone" answer is swallowed), and a rollback with no id is a no-op. The contract suite's deferred-
     * constraint case goes red only when both are undone as the bug they replaced had it: the id cleared
     * before the commit, AND a rollback with no id that throws. Merely deleting the no-op leaves it green,
     * because the emulator answers a rollback with no id as TransactionNotFoundException, which is swallowed.
     */
    async commitTransaction(connection: DatabaseConnection): Promise<void> {
        const conn = asConnection(connection)
        const transactionId = conn.transactionId
        if (!transactionId) throw new Error('RDS Data API: no transaction is open on this connection')
        // A statement failed and the caller carried on (it caught the error). Postgres has aborted the
        // transaction, and a COMMIT would quietly roll it back — node-postgres sees that as a ROLLBACK tag
        // and Kysely's pg driver throws. The Data API's answer to such a commit is unknown, so this does not
        // ask it: it rolls back and throws the same error the pg driver does.
        if (conn.failed) {
            await this.rollbackTransaction(conn)
            throw new AbortedTransactionError()
        }
        const { resourceArn, secretArn } = this.config
        let answer: CommitTransactionCommandOutput
        try {
            answer = (await this.call(
                new CommitTransactionCommand({ resourceArn, secretArn, transactionId }),
            )) as CommitTransactionCommandOutput
        } finally {
            // Whatever the answer, or none: the commit may have gone through.
            if (conn.changedSchema) this.forget()
        }
        conn.transactionId = undefined
        // The call returning is not the transaction committing: the answer says which it did. Either way the
        // transaction is over, so the id is cleared first and Kysely's follow-up rollback is a no-op.
        const outcome = commitOutcome(answer.transactionStatus)
        if (outcome === 'rolled back') throw new AbortedTransactionError()
        if (outcome === 'unknown') {
            throw new Error(
                `RDS Data API: CommitTransaction answered ${JSON.stringify(answer.transactionStatus)}, not "Transaction Committed" — the transaction's writes may not be saved`,
            )
        }
    }

    async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
        const conn = asConnection(connection)
        const transactionId = conn.transactionId
        if (!transactionId) return
        conn.transactionId = undefined
        const { resourceArn, secretArn } = this.config
        try {
            await this.call(new RollbackTransactionCommand({ resourceArn, secretArn, transactionId }))
        } catch (error) {
            // Already gone means already rolled back: the Data API rolls a transaction back itself when it
            // idles for three minutes or reaches an hour, and a failed commit ends it too. Rethrowing would
            // only replace the error that made Kysely roll back with one that says nothing about it. A cluster that
            // answers that it is resuming was paused, and a paused one has no open transaction.
            if (isTransactionGone(error)) return
            if (error instanceof DatabaseUnavailableError && error.reason === 'resuming') return
            throw error
        }
    }

    async savepoint(connection: DatabaseConnection, name: string): Promise<void> {
        await connection.executeQuery(CompiledQuery.raw(`savepoint ${quoteIdent(name)}`))
    }

    async rollbackToSavepoint(connection: DatabaseConnection, name: string): Promise<void> {
        await connection.executeQuery(CompiledQuery.raw(`rollback to savepoint ${quoteIdent(name)}`))
        // Rolling back to a savepoint is how Postgres recovers an aborted transaction.
        asConnection(connection).failed = false
    }

    async releaseSavepoint(connection: DatabaseConnection, name: string): Promise<void> {
        await connection.executeQuery(CompiledQuery.raw(`release savepoint ${quoteIdent(name)}`))
    }

    async destroy(): Promise<void> {
        this.config.client.destroy?.()
    }

    async execute(compiled: CompiledQuery, conn: RdsDataConnection): Promise<QueryResult<unknown>> {
        const { transactionId } = conn
        const problem = unsupportedStatement(compiled.sql, transactionId !== undefined)
        if (problem) throw new RdsDataUnsupportedError(problem)

        let sql = compiled.sql
        let parameters: ReturnType<typeof toSqlParameter>[] | undefined
        if (compiled.parameters.length > 0) {
            const types = await this.parameterTypes(compiled.sql, compiled.parameters.length, conn)
            if (types.length !== compiled.parameters.length) {
                throw new Error(
                    `RDS Data API: Postgres reports ${types.length} parameters for a statement sent ${compiled.parameters.length}`,
                )
            }
            sql = rewritePlaceholders(compiled.sql, (n) => castPlaceholder(n, types[n - 1]))
            parameters = compiled.parameters.map((value, i) => toSqlParameter(i + 1, value))
        }

        // From here on, whatever becomes of the statement: what is known of a statement's types may no longer hold in
        // this transaction, nor what it learns hold outside it.
        const changesSchema = mayChangeSchema(compiled.sql) || compiled.sql.includes(MIGRATION_LOCK_ID)
        if (transactionId && (changesSchema || setsApart(compiled.sql))) {
            conn.ownTypes = new Map()
            conn.changedSchema ||= changesSchema
        }
        let out: ExecuteStatementCommandOutput
        try {
            out = await this.statement(sql, transactionId, parameters)
        } finally {
            if (changesSchema && !transactionId) this.forget()
        }
        const columns = out.columnMetadata ?? []
        const rows = (out.records ?? []).map((record) => decodeRow(record, columns))
        const keyword = leadingKeyword(compiled.sql)
        const updated = out.numberOfRecordsUpdated
        const isDml = keyword === 'insert' || keyword === 'update' || keyword === 'delete' || keyword === 'merge'
        return {
            rows,
            ...(isDml || (keyword === 'with' && updated !== undefined && updated > 0)
                ? { numAffectedRows: BigInt(updated ?? 0) }
                : {}),
        }
    }

    /**
     * One read of one tenant through `public.sssb_tenant_read` (migration 0048), which describes the statement and runs it
     * in the one call. Without `rows` when the read is to be made in a transaction instead: the function cannot take the
     * statement, the database has none, or the call failed there without being cancelled or timed out. A read is safe to make again, and a failure
     * that is the statement's own then comes back as ordinary work words it, while one that is the function's (its answer
     * is larger, its values being text) does not.
     *
     * REFUSED on a connection with a transaction open. The call would not be part of it, so it would read none of its
     * writes; and sent into it, the function would leave the rest of it read-only.
     */
    async readTenant(
        compiled: CompiledQuery,
        tenantId: string,
        conn: RdsDataConnection,
    ): Promise<QueryResult<unknown> | NotInOneCall> {
        if (conn.transactionId) {
            throw new RdsDataUnsupportedError(
                'a read-only withTenant is no part of a transaction, and one is open here',
            )
        }
        const problem = unsupportedStatement(compiled.sql, false)
        if (problem) throw new RdsDataUnsupportedError(problem)
        const { memory } = this
        const missing = Date.now() - (memory.noTenantReadAt ?? -Infinity) < NO_DESCRIBER_TTL_MS
        if (missing || !tenantReadTakes(compiled.sql)) return {}
        const values = readParameters(compiled.parameters)
        if (values.length * compiled.parameters.length > TENANT_READ_PARAMETERS) return {}
        try {
            const parameters = [tenantId, compiled.sql, values].map((value, i) => toSqlParameter(i + 1, value))
            return { rows: tenantReadRows(await this.statement(TENANT_READ, undefined, parameters, 'read')) }
        } catch (error) {
            // Not sent again (`mayResend`), since its words may be a value's. A transaction's begin holds no value: it waits out
            // a resume that is one, and the read then says what else was wrong.
            if (
                error instanceof DatabaseUnavailableError &&
                error.cause instanceof Error &&
                error.cause.name === 'BadRequestException'
            ) {
                return { failed: error }
            }
            // The database's own answers, and the Data API's to a result it will not carry, which may be this one's size: its
            // columns are JSON. One that was cut short for its time would only take it again.
            const answered =
                error instanceof RdsDataDatabaseError ||
                (error instanceof Error && error.name === 'UnsupportedResultException')
            if (!answered || /canceling statement/.test(error.message)) throw error
            // The words alone prove nothing: an error can quote a value, and a value can say anything. The catalog is asked.
            if (!NO_TENANT_READ.test(error.message) || (await this.mayReadTenants())) return { failed: error }
            memory.noTenantReadAt = Date.now()
            return {}
        }
    }

    private async mayReadTenants(): Promise<boolean> {
        const out = await this.statement(HAS_TENANT_READ, undefined, undefined, 'describe')
        return out.records?.[0]?.[0]?.booleanValue === true
    }

    /**
     * The types of `sql`'s `$n` placeholders as Postgres infers them, the same inference node-postgres relies on: read
     * from the statement where it casts every one (./rds-data-casts.ts), else asked of Postgres and cached by SQL text
     * (Kysely compiles one text per query shape, so a warm process asks once per shape) for `TYPE_CACHE_TTL_MS`.
     *
     * Inside a transaction it asks there and nowhere else. A PREPARE that fails has found the same error the statement
     * would have, and aborts the transaction exactly as the statement would.
     *
     * A transaction that may have changed the schema, the migrator's from its first statement, or one set apart another way
     * (`setsApart`), KEEPS TO ITSELF: it reads no answer from the cache, which holds the columns as they were, and puts none in it, since it may still roll
     * back. What it learns is its own until its next such statement.
     */
    private async parameterTypes(sql: string, count: number, conn: RdsDataConnection): Promise<readonly string[]> {
        const { transactionId, ownTypes } = conn
        const stated = statedTypes(sql, count)
        if (stated) {
            if (!transactionId) await this.opening()
            return stated
        }
        if (transactionId && ownTypes) {
            const own = ownTypes.get(sql) ?? (await this.inferredTypes(sql, transactionId))
            ownTypes.set(sql, own)
            return own
        }
        // Held for the whole of this: an answer is kept where it was asked for, never in the memory that replaced it.
        const { memory } = this
        const cached = memory.types.get(sql)
        const ttl = this.config.typeCacheTtlMs ?? TYPE_CACHE_TTL_MS
        if (cached && Date.now() - cached.at < ttl) return cached.types

        const types = transactionId
            ? await this.describeInside(sql, transactionId)
            : await this.sharing(sql, (deadline) => this.describeOutside(sql, deadline))
        if (memory.types.size >= TYPE_CACHE_LIMIT) memory.types.clear()
        memory.types.set(sql, { types, at: Date.now() })
        return types
    }

    /**
     * One call in flight for everyone who asks the same thing at once, OUTSIDE any transaction only. A transaction never
     * waits here: it could hold the very lock the call it waits for is waiting on, which Postgres cannot see. Only an
     * answer is shared; whoever was waiting on a call that failed makes its own, and fails, if it does, for itself. So does
     * whoever has waited `SHARED_WAIT_MS`: a call a frozen process left behind may never answer.
     */
    private async sharing<T>(key: string, ask: (deadline?: number) => Promise<T>): Promise<T> {
        const { asking } = this.memory
        const began = Date.now()
        let pending = asking.get(key) as Promise<T> | undefined
        const joined = pending !== undefined
        while (pending) {
            const others = pending
            const answer = await measureDatabaseCall('sharedDescribe', () => answerWithin(others, SHARED_WAIT_MS))
            if (typeof answer === 'object') return answer.value
            // Of those that gave up on it together, one has asked again: the rest join that.
            const newer = asking.get(key) as Promise<T> | undefined
            pending = answer === 'late' && newer !== pending ? newer : undefined
        }
        // A wait on another's call is part of the wait for a paused cluster, which does not start over here.
        const asked = ask(joined ? began + this.resumeBudgetMs : undefined)
        asking.set(key, asked)
        try {
            return await asked
        } finally {
            if (asking.get(key) === asked) asking.delete(key)
        }
    }

    /**
     * Before a statement that has nothing to ask, outside a transaction, when the database may have paused: one call that
     * can be sent again if a resuming cluster throttles it, which the statement itself cannot (`mayResend`). It asks
     * whether the describe function is there, which the next statement that must be described needs to know.
     */
    private async opening(): Promise<void> {
        if (Date.now() - this.memory.answeredAt < MAY_HAVE_PAUSED_MS) return
        await this.sharing(HAS_DESCRIBER, (deadline) => this.askForDescriber(undefined, deadline))
    }

    /** Whether the database has the describe function and this role may call it: answered, not refused, when it has none. */
    private async askForDescriber(transactionId: string | undefined, deadline?: number): Promise<boolean> {
        const { describer } = this.memory
        const out = await this.statement(HAS_DESCRIBER, transactionId, undefined, 'describe', deadline)
        const present = out.records?.[0]?.[0]?.booleanValue === true
        describer[transactionId ? 'inside' : 'outside'] = { present, at: Date.now() }
        return present
    }

    /** What was seen of the function, or undefined when it was not, or was missed too long ago to go by. */
    private describerSeen(where: 'outside' | 'inside'): boolean | undefined {
        const seen = this.memory.describer[where]
        return seen && (seen.present || Date.now() - seen.at < NO_DESCRIBER_TTL_MS) ? seen.present : undefined
    }

    private async describeInside(sql: string, transactionId: string): Promise<readonly string[]> {
        const text = describableSql(sql)
        // The function refuses a semicolon (its migration says why).
        if (text.includes(';')) return this.inferredTypes(sql, transactionId)
        // A call to one that is not there would abort the transaction, so it is made only once it has been seen. The login's
        // answer will do until a transaction has had one of its own. Once a role was refused, each is asked about: the next
        // may be another role, and a role's refusal would come back whenever another's answer had taken its place.
        const { describer } = this.memory
        const seen = describer.refusedInside ? undefined : this.describerSeen(describer.inside ? 'inside' : 'outside')
        const present = seen ?? (await this.askForDescriber(transactionId))
        return present ? this.describeInOneCall(text, transactionId) : this.inferredTypes(sql, transactionId)
    }

    private async describeOutside(sql: string, deadline?: number): Promise<readonly string[]> {
        const text = describableSql(sql)
        if (!text.includes(';') && this.describerSeen('outside') !== false) {
            try {
                return await this.describeInOneCall(text, undefined, deadline)
            } catch (error) {
                if (this.describerSeen('outside') !== false) throw error
            }
        }
        // PREPARE and the read of what it made must share a connection: a short transaction of their own.
        const { resourceArn, secretArn, database } = this.config
        const begun = (await this.call(
            new BeginTransactionCommand({ resourceArn, secretArn, database }),
            'describe',
            deadline,
        )) as BeginTransactionCommandOutput
        const txId = begun.transactionId!
        try {
            return await this.inferredTypes(sql, txId)
        } finally {
            await this.call(
                new RollbackTransactionCommand({ resourceArn, secretArn, transactionId: txId }),
                'describe',
            ).catch(() => undefined)
        }
    }

    /** `public.sssb_describe` (migration 0047): the three statements of `inferredTypes`, in one. */
    private async describeInOneCall(
        text: string,
        transactionId: string | undefined,
        deadline?: number,
    ): Promise<readonly string[]> {
        const { describer } = this.memory
        const where = transactionId ? 'inside' : 'outside'
        try {
            const out = await this.statement(DESCRIBE, transactionId, [toSqlParameter(1, text)], 'describe', deadline)
            describer[where] = { present: true, at: Date.now() }
            return typesIn(out)
        } catch (error) {
            if (error instanceof Error && NOT_CALLABLE.test(error.message)) {
                describer[where] = { present: false, at: Date.now() }
                if (transactionId) describer.refusedInside = true
            }
            throw error
        }
    }

    /** The types read back from `pg_prepared_statements` after a PREPARE, in three calls on one transaction. */
    private async inferredTypes(sql: string, txId: string): Promise<readonly string[]> {
        const name = `sssb_describe_${randomUUID().replace(/-/g, '')}`
        await this.statement(`PREPARE ${name} AS ${describableSql(sql)}`, txId, undefined, 'describe')
        // ../../db/describe-sql.ts says how the types are named. An explicit `::domain` cast written in the SQL still
        // truncates: an accepted limit (ADR-0002's addendum).
        const out = await this.statement(
            `SELECT ${baseTypeNames('p.parameter_types')} AS types FROM pg_catalog.pg_prepared_statements p WHERE p.name = '${name}'`,
            txId,
            undefined,
            'describe',
        )
        await this.statement(`DEALLOCATE ${name}`, txId, undefined, 'describe')
        return typesIn(out)
    }

    private async statement(
        sql: string,
        transactionId: string | undefined,
        parameters?: ReturnType<typeof toSqlParameter>[],
        kind: CallKind = 'statement',
        deadline?: number,
    ): Promise<ExecuteStatementCommandOutput> {
        const { resourceArn, secretArn, database } = this.config
        return (await this.call(
            new ExecuteStatementCommand({
                resourceArn,
                secretArn,
                database,
                sql,
                parameters,
                transactionId,
                includeResultMetadata: true,
                // int8 and numeric come back as strings, as node-postgres returns them, instead of a JS
                // number that silently loses precision past 2^53.
                resultSetOptions: { decimalReturnType: 'STRING', longReturnType: 'STRING' },
            }),
            kind,
            deadline,
        )) as ExecuteStatementCommandOutput
    }

    /**
     * Sends a command, waiting out a cluster that is resuming (SSSB's non-production stack pauses: min capacity 0). A
     * call outside a transaction that has not been sent yet waits first if a resume is known to be under way. What may
     * be sent again is `mayResend`'s to say; nothing else is, here or in the SDK (`maxAttempts: 1` in ./db-data-api.ts): AWS
     * warns that a retried statement whose first attempt actually finished can write twice.
     *
     * Every command this dialect sends passes through here, so here is where the request-timing line
     * (`@sssb/kit/observability/request-timing`) times the database: `kind` says whether the call is work or part of a
     * parameter-type describe, and a wait for a resuming cluster is the call's own time. `until` is when that wait must
     * end, for a caller that has waited already; a budget of the call's own when omitted.
     */
    private call(command: RdsDataCommand, kind: CallKind = 'statement', deadline?: number): Promise<unknown> {
        return measureDatabaseCall(kind === 'read' ? 'statement' : kind, () =>
            this.callUntimed(command, kind, deadline),
        )
    }

    private async callUntimed(command: RdsDataCommand, kind: CallKind, until?: number): Promise<unknown> {
        let deadline = until
        const wait = (error?: unknown): Promise<void> => {
            deadline ??= Date.now() + this.resumeBudgetMs
            return this.#resume.join(deadline, error)
        }
        const opensWork = transactionIdOf(command) === undefined
        for (;;) {
            while (opensWork && this.#resume.resuming) await wait()
            try {
                return await this.send(command)
            } catch (error) {
                if (this.mayResend(command, error, kind)) {
                    await wait(error)
                    continue
                }
                const reason = unavailableReason(error)
                throw reason ? unavailable(reason, error) : normalizeDatabaseError(error)
            }
        }
    }

    private async send(command: RdsDataCommand): Promise<unknown> {
        const transactionId = transactionIdOf(command)
        const runsStatement = command instanceof ExecuteStatementCommand
        try {
            const answer = await this.config.client.send(command)
            this.memory.answeredAt = Date.now()
            if (transactionId && runsStatement) this.#usedTransactions.add(transactionId)
            return answer
        } finally {
            if (transactionId && !runsStatement) this.#usedTransactions.delete(transactionId)
        }
    }

    /**
     * Whether sending `command` again can't repeat anything.
     *
     * - A BeginTransaction runs no statement: at worst the failed attempt left an empty transaction, which the Data API
     *   rolls back after three idle minutes. So it is sent again after any answer that the database is resuming, and
     *   after a throttle, which an adopter's log shows while a cluster resumes (docs/decision-log.md, 2026-11-24).
     * - A statement only after `DatabaseResumingException` itself, which AWS documents as cancelled. AWS's Data API
     *   pages do not say that a throttled statement did not run, so a throttled one is not sent again.
     * - A describe outside a transaction after anything a BeginTransaction is sent again after: it reads the catalog, runs
     *   nothing of the statement it asks about, and writes nothing. So is a tenant's read (`readTenant`), which the
     *   database lets write nothing, but not after a `BadRequestException`: that one is known by its words, and a read's
     *   can quote a request's value.
     * - In a transaction, only until a statement has succeeded in it. After that the session existed, and a pause has
     *   ended it and the work in it: there is no transaction left to go on with.
     * - A rollback after a throttle (safeinsights/sssb#358). Sending a rollback twice changes nothing: if the first one
     *   ended the transaction, the second is answered that the transaction is not found, which `rollbackTransaction`
     *   counts as done. Not sending it again would leave the transaction open, holding its locks (a claim's `FOR UPDATE`
     *   rows, the migration lock), until the Data API ends it after three idle minutes. Any other failure of a rollback
     *   is final, as before.
     * - A commit, never: one whose first attempt went through would be answered that the transaction is not found, and
     *   its outcome lost.
     */
    private mayResend(command: RdsDataCommand, error: unknown, kind: CallKind): boolean {
        const writesNothing = kind === 'read' || (kind === 'describe' && transactionIdOf(command) === undefined)
        if (kind === 'read' && error instanceof Error && error.name === 'BadRequestException') return false
        if (command instanceof BeginTransactionCommand || writesNothing) {
            const reason = unavailableReason(error)
            return reason === 'resuming' || reason === 'throttled'
        }
        if (command instanceof RollbackTransactionCommand) return unavailableReason(error) === 'throttled'
        if (!(command instanceof ExecuteStatementCommand) || !wasCancelledUnrun(error)) return false
        const { transactionId } = command.input
        return transactionId === undefined || !this.#usedTransactions.has(transactionId)
    }
}

export class RdsDataConnection implements DatabaseConnection {
    transactionId: string | undefined
    /**
     * A statement in the open transaction failed, so Postgres has likely aborted it (see commitTransaction).
     * Not set for a refusal made before any call, nor for the Data API's own request validation, neither of
     * which reaches the database. That validation error is recognised by the name `ValidationException`,
     * which the emulator uses and the SDK does not model; step 4 of docs/runbooks/data-api.md records the
     * name AWS actually sends. Cleared by a successful `ROLLBACK TO SAVEPOINT`, Postgres's way back.
     */
    failed = false
    /**
     * The types this transaction has learned for itself, once it keeps to itself (`RdsDataDriver.parameterTypes`); undefined
     * before that, and for a transaction that never does.
     */
    ownTypes: Map<string, readonly string[]> | undefined
    /** It may have changed what other statements' types are, once it commits. */
    changedSchema = false

    private readonly driver: RdsDataDriver

    constructor(driver: RdsDataDriver) {
        this.driver = driver
    }

    async executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
        let result: QueryResult<unknown>
        try {
            result = await this.driver.execute(compiledQuery, this)
        } catch (error) {
            const neverReachedDatabase =
                error instanceof RdsDataUnsupportedError ||
                (error instanceof Error && error.name === 'ValidationException')
            if (this.transactionId && !neverReachedDatabase) this.failed = true
            throw error
        }
        // Inside a transaction only `ROLLBACK TO SAVEPOINT` gets past unsupportedStatement with this keyword,
        // and when it succeeds the transaction is usable again — whether Kysely's savepoint API sent it or
        // raw SQL did (inside db.transaction() and withTenant, raw SQL is the only way to send it).
        if (this.transactionId && leadingKeyword(compiledQuery.sql) === 'rollback') this.failed = false
        return result as QueryResult<R>
    }

    /** `RdsDataDriver.readTenant`, on this connection. */
    async readTenant<R>(compiled: CompiledQuery, tenantId: string): Promise<QueryResult<R> | NotInOneCall> {
        return (await this.driver.readTenant(compiled, tenantId, this)) as QueryResult<R> | NotInOneCall
    }

    // eslint-disable-next-line require-yield -- an async generator that refuses before its first chunk
    async *streamQuery(): AsyncIterableIterator<never> {
        throw new RdsDataUnsupportedError('the Data API returns whole result sets (at most 1 MiB); it cannot stream')
    }
}

/** The rows of a tenant's read: its first record names the result's types, and the first row's carries the columns'. */
function tenantReadRows(out: ExecuteStatementCommandOutput): Record<string, unknown>[] {
    const json = (record: readonly Field[] | undefined, i: number): unknown =>
        record?.[i]?.stringValue === undefined ? undefined : JSON.parse(record[i].stringValue)
    const [head, ...records] = out.records ?? []
    const types = json(head, 0) as string[] | undefined
    const names = json(records[0], 0) as string[] | undefined
    if (!types || (records.length > 0 && names?.length !== types.length)) {
        throw new Error('RDS Data API: could not read the answer of public.sssb_tenant_read')
    }
    return records.map((record) => {
        const cells = json(record, 1) as (string | null)[]
        // Of two columns with one name the last is kept, as node-postgres does.
        return Object.fromEntries(
            types.map((type, i) => [names![i], cells[i] === null ? null : decodeText(cells[i]!, type)]),
        )
    })
}

export function asConnection(connection: DatabaseConnection): RdsDataConnection {
    if (!(connection instanceof RdsDataConnection)) throw new Error('not an RDS Data API connection')
    return connection
}

/** TransactionNotFoundException by name, or by the message older Data API versions sent in a BadRequest. */
function isTransactionGone(error: unknown): boolean {
    if (!(error instanceof Error)) return false
    return error.name === 'TransactionNotFoundException' || /transaction\b.*\bnot found/i.test(error.message)
}

/** `pending`'s answer, or why there is none: it failed, or it has not come within `ms`. */
async function answerWithin<T>(pending: Promise<T>, ms: number): Promise<{ readonly value: T } | 'failed' | 'late'> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), ms)
    })
    try {
        return await Promise.race([
            pending.then(
                (value) => ({ value }),
                () => 'failed' as const,
            ),
            late,
        ])
    } finally {
        clearTimeout(timer)
    }
}

/** The one array a describe answers with. */
function typesIn(out: ExecuteStatementCommandOutput): readonly string[] {
    const types = out.records?.[0]?.[0]?.arrayValue?.stringValues
    if (!types || types.some((type) => type === null)) {
        throw new Error('RDS Data API: could not read the parameter types Postgres inferred')
    }
    return types as string[]
}

function transactionIdOf(command: RdsDataCommand): string | undefined {
    return 'transactionId' in command.input ? command.input.transactionId : undefined
}

function quoteIdent(name: string): string {
    return `"${name.replace(/"/g, '""')}"`
}
