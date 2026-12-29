import {
    type Expression,
    type Kysely,
    type RawBuilder,
    type SelectQueryBuilder,
    sql,
    type SqlBool,
    type Transaction,
} from 'kysely'
import type { KeysetPosition } from '../core/keyset'
import type { DbIsolation, TenantWork } from '../ports/db'
import { jsonb } from './jsonb'
import type { DB } from './schema'
import { runWithTenant, transactionKeepingWorkError } from './with-tenant'

/**
 * The database family (ADR-0015, second addendum, point 3): what is specific to one database engine, gathered behind
 * one object so the framework's logic stays generic over the engine. SSSB has one family today, Postgres, with three
 * transports (pglite, node-postgres, the RDS Data API); a second family (libsql, safeinsights/sssb#174)
 * is a second object of this shape, not a fork of the data layer.
 *
 * A family owns:
 *
 *  - its DIALECT HELPERS, the few places the framework's runtime logic needs engine SQL: encoding a JSON value, locking
 *    a row for the rest of the transaction, the database's own clock, the tenant in scope, and the keyset ordering. The
 *    framework's data modules (`./jobs.ts`, `./schedules.ts`, `./webhooks.ts`, `./audit.ts`, `./notifications.ts`, `./keyset.ts`) call
 *    these and write no engine SQL of their own; `tests/lint/db-family-fence.test.ts` holds them to it;
 *  - its ISOLATION, the guarantee every one of its transports declares as `DbPort.isolation`;
 *  - its TENANT SCOPE, the mechanism behind `DbPort.withTenant` that every one of its transports runs;
 *  - its MIGRATIONS (`./migrations/`) and its MIGRATOR (`./migrate.ts`), which reads the engine's own bookkeeping;
 *  - its ISOLATION PROOFS, the framework's half and the app's (`./family-suite.ts` says what each is, and why the
 *    app's belongs to its family too);
 *  - its catalog-reading tooling (`./app-roles.ts`, the conformance suite's schema reads, the contract server).
 *
 * The family comes in two halves, by who imports them. This module is the RUNTIME half: the data modules and the
 * transports import it on the request path, so it imports nothing but Kysely, `./jsonb` and `./with-tenant`, statically
 * or by `import()`: a bundler follows a literal `import()` into the server build. The SUITE half, `./family-suite.ts`,
 * loads the migrations, the migrator and the proofs for the conformance suite and the contract runner.
 *
 * Today's modules are referenced where they stand, not moved: docs cite them by path.
 *
 * Choosing a family from the app's declaration comes with the second family. Until then `family` is Postgres.
 */
export interface DbFamily {
    readonly name: string
    /** What its transports declare as `DbPort.isolation`: how the database keeps one tenant from another. */
    readonly isolation: DbIsolation
    /** A JSON value as a column parameter (`jsonb` in Postgres), safe for an array as well as an object. */
    json<T>(value: T): RawBuilder<T>
    /** The selected rows, locked for the rest of the transaction (`FOR UPDATE` in Postgres). Use with `$call`. */
    lockRow<D, TB extends keyof D, O>(query: SelectQueryBuilder<D, TB, O>): SelectQueryBuilder<D, TB, O>
    /**
     * Waits for, then takes, a lock on `key` held until `trx` ends, so transactions that take the same key run their
     * work one after another (a transaction-scoped advisory lock on a 64-bit hash of `key` in Postgres; two keys that
     * hash alike only wait on each other). The same statement bounds how long `trx` may then sit idle to ten seconds
     * (`idle_in_transaction_session_timeout`), so a server frozen before its commit is cut off, and the lock released,
     * within seconds. Take it before the transaction locks or writes anything another request could wait on.
     *
     * With `{ boundIdle: false }` it takes the lock alone and leaves the transaction's idle timeout as it was: for a
     * transaction SSSB does not own (an app's, handed to a function of SSSB's), whose pace is the app's to set, and
     * which may already hold locks of its own; the function that takes it there says why that cannot hang
     * (`revokePersonalTokensIn`, ./personal-tokens.ts).
     *
     * With `{ waitMs }` (a whole number of milliseconds, and the idle bound) the wait itself is bounded too: the same
     * statement sets the transaction's `lock_timeout` before it waits, so a lock held longer fails the statement with
     * SQLSTATE 55P03 (`lock_not_available`), and every later lock the transaction waits on (a row's) is bounded alike.
     */
    lockKey(trx: Transaction<DB>, key: string, options?: { boundIdle?: boolean; waitMs?: number }): Promise<void>
    /**
     * The clock every EXPIRY is judged on, as a value to compare or write: `now()` in Postgres, the transaction's start.
     * Under the simulated database it is the Simulator's world clock instead (`setWorldClock`), bound as a timestamp,
     * so advancing the clock expires a token or a login. An instant that is compared with it, an expiry a module sets,
     * comes from `currentInstant()`, so both sides read one clock.
     */
    currentTime(): RawBuilder<string>
    /**
     * The database's own clock, as `currentTime` is without the world clock: `now()` in Postgres, in a deployment and in
     * the simulated world alike. For a comparison with an instant the server's own clock set (a webhook's expiry), which
     * the simulated world does not move.
     */
    realTime(): RawBuilder<string>
    /**
     * The instant the statement runs, on the database's own REAL clock (`clock_timestamp()` in Postgres), where
     * `currentTime` is the same for the whole transaction: two rows written one after the other keep their order. It
     * never follows the world clock: it is compared with instants taken from the server's own clock (a write's
     * deadline, a webhook's expiry), which the simulated world does not move.
     */
    writeTime(): RawBuilder<string>
    /**
     * The tenant `runWithTenant` scoped the transaction to, as a value to write: the very expression the isolation
     * policies compare `tenant_id` with. NULL outside such a transaction, which a NOT NULL `tenant_id` refuses.
     */
    scopedTenant(): RawBuilder<string>
    /**
     * The tenant `trx` is scoped to, read from the database, or null outside a tenant's transaction: the uuid in its
     * canonical text (lower case, hyphenated), however the scope spelled it, since the isolation policies read it through
     * the same `::uuid` cast. A scope that is no uuid throws, as every query those policies guard would.
     */
    tenantInScope(trx: Transaction<DB>): Promise<string | null>
    /**
     * Whether the statement runs as the role `runWithTenant` switched to (`app_user` in Postgres), as a value to select
     * beside something else, so that asking costs no statement of its own.
     */
    inTenantRole(): RawBuilder<boolean>
    /**
     * One page of a keyset read: `query`'s rows after `after` (or the first page), newest first by `orderColumn` then
     * `id`, at most `take` of them, each with `keyset_at`, the ordering instant as an ISO-8601 UTC string to the
     * microsecond (the cursor's `at`). `./keyset.ts` owns the paging itself: the clamp, the probe row, the cursor.
     */
    keysetSlice<TB extends keyof DB, O>(
        query: SelectQueryBuilder<DB, TB, O>,
        page: { orderColumn: string; after: KeysetPosition | null; take: number },
    ): SelectQueryBuilder<DB, TB, O & { keyset_at: string }>
    /**
     * The tenant scope every transport's `withTenant` runs: `fn` inside one transaction scoped to `tenantId`, a read-only
     * one when `work` says so. (The RDS Data API's own read-only path runs without one:
     * `../adapters/real/rds-data-tenant-read.ts`.)
     */
    runWithTenant<T>(
        db: Kysely<DB>,
        tenantId: string,
        fn: (trx: Transaction<DB>) => Promise<T>,
        work?: TenantWork,
    ): Promise<T>
    /**
     * Runs a PERSON ERASER inside `trx`, a transaction `runWithTenant` scoped, and returns what it returned: in Postgres
     * a `SECURITY DEFINER` function, the framework's `sssb_erase_person` (migration 0023) or one an app's migration
     * generated (`@sssb/kit/db/person-eraser`, `sssb_erase_from_<table>`). `name` must be such a function's name
     * (`sssb_erase_` and lower-case letters, digits and underscores); anything else throws before any SQL is sent.
     */
    callPersonEraser(trx: Transaction<DB>, name: string, input: PersonEraserCall): Promise<unknown>
    /**
     * The tables among `tables` (in the public schema) whose `id` column is a key a scan can page by: their primary key,
     * alone (as in every framework table), which is unique and never null. The replay after
     * a backup restore pages such a table by `id` (`@sssb/kit/server-lib/personal-data`'s replay, safeinsights/sssb#401);
     * any other it reads by value.
     */
    idKeyedTables(trx: Transaction<DB>, tables: readonly string[]): Promise<Set<string>>
    /**
     * Whether the uuid column `column` is one of `ids`, which travel as ONE array parameter: the statement's text is as
     * long for one id as for thousands, where `in` writes a cast parameter for each and the RDS Data API refuses a
     * statement past 65,536 characters (safeinsights/sssb#1355). A caller bounds the list (`IDS_PER_STATEMENT`,
     * ./insert-lots.ts). Sent as an array of text and cast in the database: AWS says that the Data API does not support
     * arrays of UUIDs, and not whether it means the ones it is sent. `ARRAY(SELECT …)` makes the cast once a statement,
     * whatever its plan: written as a cast of the array, or as `IN (SELECT …)`, Postgres made it again for each row it
     * looked at, tens of seconds for 12,000 ids of 11,000 rows.
     */
    idAmong(column: string, ids: readonly string[]): RawBuilder<SqlBool>
    /**
     * Writes what the replay after a backup restore matched to each of `matches`' targets (`found_sealed`) in the tenant,
     * in one statement of two array parameters, however many there are (./personal-data-replay.ts).
     */
    writeReplayMatches(
        trx: Transaction<DB>,
        tenantId: string,
        matches: readonly { requestId: string; sealed: string }[],
    ): Promise<void>
    /**
     * The most bytes `value` takes in JSON, as its text in a string or as itself (an array's elements are strings of
     * their own there), quotes and what is escaped included; 0 for a NULL.
     */
    jsonBytes(value: Expression<unknown>): RawBuilder<number>
    /**
     * The tables among `tables` (in the public schema) whose primary key is `id` alone and of a type whose text names the
     * value exactly, with that type: those `readEveryRow` (./rows-in-pages.ts) can read by it. A `timestamptz`, say, comes
     * to JavaScript without its microseconds. One the transaction's role may read by some columns alone is left out, since
     * a row's version is not among them.
     */
    exactKeys(trx: Transaction<DB>, tables: readonly string[]): Promise<Map<string, ExactKeyType>>
    /** The text of a key, as `keyAmong` and `keyAfter` take it. */
    keyText(key: Expression<unknown>): RawBuilder<string>
    /** Whether the key `column`, of type `type`, is one of `keys`: `idAmong` for any exact type. */
    keyAmong(column: string, type: ExactKeyType, keys: readonly string[]): RawBuilder<SqlBool>
    /** Whether the key `column`, of type `type`, comes after `key`. */
    keyAfter(column: string, type: ExactKeyType, key: string): RawBuilder<SqlBool>
    /** A group's `value`s as one array, in the order of the column `orderBy`. */
    gathered(value: Expression<unknown>, orderBy: string): RawBuilder<string[]>
    /** The last of a group's `value`s, in the order of the column `orderBy`. */
    lastOf(value: Expression<unknown>, orderBy: string): RawBuilder<string>
    /** The version of `table`'s row, which every change to the row makes a new one: its `xmin`, in Postgres. */
    rowVersion(table: string): RawBuilder<string>
    /** The name of `value`'s type. */
    typeName(value: Expression<unknown>): RawBuilder<string>
    /** The type that `type`, a name `typeName` gave, comes down to: a domain's, however many domains it is over. */
    baseType(trx: Transaction<DB>, type: string): Promise<string>
    /**
     * At most `length` of the bytes of `value`, whose type is `type`, from the byte `from`, the first being 1, in base64:
     * a `bytea`'s own, any other's text in UTF-8. Bytes and not characters, so a piece's size is known.
     */
    pieceOf(value: Expression<unknown>, type: string, from: number, length: number): RawBuilder<string>
    /** How many bytes `pieceOf` cuts `value` from. */
    bytesOf(value: Expression<unknown>, type: string): RawBuilder<number>
    /**
     * The value of type `type` whose bytes `pieceOf` gave: JSON parsed, a `bytea` as it is, a text its text, as the
     * transports give them. A value of any other type is the text Postgres writes it as.
     */
    fromBytes(type: string, bytes: Buffer): unknown
    /**
     * Deletes at most `limit` of the tenant's audit rows older than `cutoff`, the oldest first (sparing those of a
     * personal-data request still open or due), and returns, for each org it deleted from, how many rows went and how
     * many of them were not `audit.purged` rows (`AuditPurgeCount`; safeinsights/sssb#982). In Postgres it is the
     * `SECURITY DEFINER` function `sssb_purge_audit_events` (migration 0038), which only its owner may execute. So `db` is the raw handle, the
     * owner's connection, never a `withTenant` one: the transaction names the tenant without switching to `app_user`,
     * who may not call it. `then` runs in the same transaction after the delete, with the counts, so the purge's own
     * audit rows commit with it or not at all.
     */
    purgeAuditEvents(
        db: Kysely<DB>,
        tenantId: string,
        batch: AuditPurgeBatch,
        then: (trx: Transaction<DB>, deletedByOrg: ReadonlyMap<string, AuditPurgeCount>) => Promise<void>,
    ): Promise<ReadonlyMap<string, AuditPurgeCount>>
    /**
     * Deletes, in one transaction, at most `limit` of the tenant's command-line login codes, device requests and device
     * rate windows that are past their use and its grace, the longest dead first, skipping rows another transaction
     * holds, and returns how many of each went (`LoginSweepCount`; safeinsights/sssb#1003). In Postgres it is the
     * `SECURITY DEFINER` function `sssb_sweep_logins` (migration 0045), which only its owner may execute, so `db` is
     * the raw handle, the owner's connection, as for `purgeAuditEvents`.
     */
    sweepLogins(db: Kysely<DB>, tenantId: string, limit: number): Promise<LoginSweepCount>
}

/** The types of key whose text names the value exactly, as Postgres names them. */
const EXACT_KEY_TYPES = ['uuid', 'text', 'character varying', 'smallint', 'integer', 'bigint', 'numeric'] as const
export type ExactKeyType = (typeof EXACT_KEY_TYPES)[number]

/** What one call of the login sweep deleted in one tenant, by table. */
export interface LoginSweepCount {
    readonly cliLoginCodes: number
    readonly deviceLogins: number
    readonly deviceLoginRates: number
}

/** What one call of the audit purge deleted in one org: every row, and those that were not `audit.purged` rows. */
export interface AuditPurgeCount {
    readonly deleted: number
    readonly others: number
}

/** One call of the audit purge: rows written before `cutoff`, at most `limit` of them (1 to 10,000). */
export interface AuditPurgeBatch {
    readonly cutoff: Date
    readonly limit: number
}

/** What every person eraser takes: the person, and the two replacements it writes (each `erased:<uuid>`). */
export interface PersonEraserCall {
    /** The identity provider's id of the person. */
    readonly userId: string
    /** Their addresses; compared ignoring case. */
    readonly emails: readonly string[]
    /** The evidence pseudonym, findable again through the replay log. */
    readonly pseudonym: string
    /** The random token nothing finds again. */
    readonly unlinked: string
}

/** A person eraser's name: `sssb_erase_person`, or `sssb_erase_from_<table>`; at most Postgres's 63 bytes. */
const ERASER_NAME = /^sssb_erase_[a-z0-9_]{1,52}$/

/**
 * The Simulator's world clock, set only by the simulated database (`setWorldClock`, called from `adapters/fake/db.ts`
 * when that database is used) and never in a deployment: null means the database's own clock.
 */
let worldClock: (() => Date) | null = null

/**
 * Makes `currentTime()` and `currentInstant()` read `clock`, the Simulator's world clock, from here on; `null` returns
 * them to the database's own. Called by the simulated database alone: a deployment never calls it, so its expiries are
 * judged on `now()` as before.
 */
export function setWorldClock(clock: (() => Date) | null): void {
    worldClock = clock
}

/**
 * The instant `family.currentTime()` stands for, as a `Date`: the world clock under the simulated database, else the
 * server's own. A module that SETS an expiry later judged by `currentTime()` takes it from here, so a world advanced by
 * a day does not mint tokens already expired.
 */
export function currentInstant(): Date {
    return worldClock?.() ?? new Date()
}

/** A key's type, written as SQL: one of the names above and nothing else. */
const keyType = (type: ExactKeyType): RawBuilder<unknown> => {
    if (!EXACT_KEY_TYPES.includes(type))
        throw new Error(`SSSB: \`${String(type)}\` is not a type of key read by its text`)
    return sql.raw(type)
}
const keyAmong = (column: string, type: ExactKeyType, keys: readonly string[]): RawBuilder<SqlBool> =>
    sql<SqlBool>`${sql.ref(column)} = ANY (ARRAY(SELECT named::${keyType(type)} FROM unnest(${[...keys]}::text[]) AS named))`
/** What `pieceOf` cuts. */
const bytesIn = (value: Expression<unknown>, type: string): RawBuilder<unknown> =>
    type === 'bytea' ? sql`${value}::bytea` : sql`convert_to(${value}::text, 'UTF8')`

const postgresFamily: DbFamily = {
    name: 'postgres',
    // Row-level security: every tenant table's policy compares `tenant_id` with the transaction's tenant setting,
    // under a role that cannot bypass it (ADR-0004).
    isolation: 'rls',
    json: jsonb,
    lockRow: (query) => query.forUpdate(),
    lockKey: async (trx, key, options) => {
        const waitMs = options?.waitMs
        if (waitMs !== undefined) {
            if (!Number.isInteger(waitMs) || waitMs < 1 || options?.boundIdle === false) {
                throw new Error('family.lockKey: waitMs is a whole number above 0, and comes with the idle bound')
            }
            // The bound is set before the wait begins, in the same statement: the lock's argument reads the setting, so the
            // lock cannot be taken before it. The setting is a bound parameter, `<n>ms`.
            await sql`
                SELECT pg_catalog.set_config('idle_in_transaction_session_timeout', '10s', true) AS timeout
                FROM pg_catalog.set_config('lock_timeout', ${`${waitMs}ms`}, true) AS bound(setting),
                    LATERAL pg_catalog.pg_advisory_xact_lock(
                        pg_catalog.hashtextextended(${key}, 0 * pg_catalog.length(bound.setting))
                    )
            `.execute(trx)
            return
        }
        if (options?.boundIdle === false) {
            // The key is a bound parameter. A text column, not the lock's `void`, which the RDS Data API cannot return.
            await sql`
                SELECT 'locked'::text AS locked FROM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${key}, 0))
            `.execute(trx)
            return
        }
        // The key is a bound parameter; the timeout is set where the lock is taken, in one statement.
        await sql`
            SELECT pg_catalog.set_config('idle_in_transaction_session_timeout', '10s', true) AS timeout
            FROM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${key}, 0))
        `.execute(trx)
    },
    currentTime: () => (worldClock ? sql<string>`${worldClock().toISOString()}::timestamptz` : sql<string>`now()`),
    realTime: () => sql<string>`now()`,
    writeTime: () => sql<string>`clock_timestamp()`,
    scopedTenant: () => sql<string>`NULLIF(current_setting('app.current_tenant', true), '')::uuid`,
    inTenantRole: () => sql<boolean>`current_user = 'app_user'`,
    tenantInScope: async (trx) => {
        const { rows } = await sql<{ tenant: string | null }>`
            SELECT NULLIF(current_setting('app.current_tenant', true), '')::uuid::text AS tenant
        `.execute(trx)
        return rows[0]?.tenant ?? null
    },
    keysetSlice: (query, { orderColumn, after, take }) => {
        // ONE reference to the ordering column, used by the comparison, the cursor rendering and the ORDER BY.
        // `sql.ref` quotes it as an identifier; `./keyset.ts`'s type restricted it to a real column of the table, and
        // nothing from a request ever reaches it. Both halves of `after` are bound parameters, pattern-checked before
        // they got here (`parseDbKeysetCursor`).
        const orderRef = sql.ref(orderColumn)
        const windowed = after
            ? query.where(sql<SqlBool>`(${orderRef}, id) < (${after.at}::timestamptz, ${after.id}::uuid)`)
            : query
        return windowed
            .select(
                sql<string>`to_char(${orderRef} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('keyset_at'),
            )
            .orderBy(orderRef, 'desc')
            .orderBy(sql`id`, 'desc')
            .limit(take)
    },
    runWithTenant,
    callPersonEraser: async (trx, name, { userId, emails, pseudonym, unlinked }) => {
        if (!ERASER_NAME.test(name)) throw new Error(`SSSB db: \`${name}\` is not a person eraser's name`)
        // The name is checked above and quoted as an identifier; every value is a bound parameter.
        const { rows } = await sql<{ result: unknown }>`
            SELECT ${sql.id('public', name)}(${userId}, ${[...emails]}::text[], ${pseudonym}, ${unlinked}) AS result
        `.execute(trx)
        return rows[0]?.result
    },
    idKeyedTables: async (trx, tables) => {
        if (tables.length === 0) return new Set()
        // Every name is a bound parameter; the catalogs are read as the caller's role, which may read them.
        const { rows } = await sql<{ name: string }>`
            SELECT c.relname AS name
            FROM pg_catalog.pg_index i
            JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
            WHERE n.nspname = 'public' AND c.relname = ANY (${[...tables]}::text[])
              AND i.indisprimary AND i.indisvalid AND i.indnkeyatts = 1 AND i.indexprs IS NULL AND a.attname = 'id'
        `.execute(trx)
        return new Set(rows.map((row) => row.name))
    },
    idAmong: (column, ids) => keyAmong(column, 'uuid', ids),
    writeReplayMatches: async (trx, tenantId, matches) => {
        await sql`
            UPDATE personal_data_replay_targets AS target
            SET found_sealed = matched.sealed
            FROM unnest(
                ${matches.map(({ requestId }) => requestId)}::text[],
                ${matches.map(({ sealed }) => sealed)}::text[]
            ) AS matched(request_id, sealed)
            WHERE target.tenant_id = ${tenantId}::uuid AND target.request_id = matched.request_id::uuid
        `.execute(trx)
    },
    jsonBytes: (value) =>
        sql<number>`coalesce(greatest(octet_length(to_json(${value}::text)::text), octet_length(to_json(${value})::text)), 0)`,
    exactKeys: async (trx, tables) => {
        if (tables.length === 0) return new Map()
        const { rows } = await sql<{ name: string; type: ExactKeyType }>`
            SELECT c.relname AS name, pg_catalog.format_type(a.atttypid, NULL) AS type
            FROM pg_catalog.pg_index i
            JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
            WHERE n.nspname = 'public' AND c.relname = ANY (${[...tables]}::text[])
              AND i.indisprimary AND i.indisvalid AND i.indnkeyatts = 1 AND i.indexprs IS NULL AND a.attname = 'id'
              AND pg_catalog.format_type(a.atttypid, NULL) = ANY (${[...EXACT_KEY_TYPES]}::text[])
              AND pg_catalog.has_table_privilege(c.oid, 'SELECT')
        `.execute(trx)
        return new Map(rows.map((row) => [row.name, row.type]))
    },
    keyText: (key) => sql<string>`${key}::text`,
    keyAmong,
    keyAfter: (column, type, key) => sql<SqlBool>`${sql.ref(column)} > ${key}::text::${keyType(type)}`,
    gathered: (value, orderBy) => sql<string[]>`array_agg(${value} ORDER BY ${sql.ref(orderBy)})`,
    lastOf: (value, orderBy) => sql<string>`(array_agg(${value} ORDER BY ${sql.ref(orderBy)} DESC))[1]`,
    rowVersion: (table) => sql<string>`${sql.ref(`${table}.xmin`)}::text`,
    typeName: (value) => sql<string>`pg_typeof(${value})::text`,
    baseType: async (trx, type) => {
        const { rows } = await sql<{ type: string }>`
            WITH RECURSIVE down AS (
                SELECT oid, typbasetype FROM pg_catalog.pg_type WHERE oid = ${type}::text::regtype
                UNION ALL
                SELECT t.oid, t.typbasetype FROM pg_catalog.pg_type t JOIN down ON t.oid = down.typbasetype
            )
            SELECT pg_catalog.format_type(oid, NULL) AS type FROM down WHERE typbasetype = 0
        `.execute(trx)
        return rows[0]?.type ?? type
    },
    pieceOf: (value, type, from, length) =>
        sql<string>`encode(substr(${bytesIn(value, type)}, ${from}::int, ${length}::int), 'base64')`,
    bytesOf: (value, type) => sql<number>`octet_length(${bytesIn(value, type)})`,
    fromBytes: (type, bytes) => {
        if (type === 'bytea') return bytes
        const text = bytes.toString('utf8')
        return type === 'json' || type === 'jsonb' ? (JSON.parse(text) as unknown) : text
    },
    purgeAuditEvents: (db, tenantId, { cutoff, limit }, then) =>
        transactionKeepingWorkError(db, async (trx) => {
            // The tenant alone, transaction-locally, as `runWithTenant` sets it but with no role: the function's
            // EXECUTE is its owner's, and `app_user` holds none. Every value is a bound parameter.
            await sql`SELECT set_config('app.current_tenant', ${tenantId}, true)`.execute(trx)
            const { rows } = await sql<{ counts: unknown }>`
                SELECT public.sssb_purge_audit_events(${cutoff.toISOString()}::timestamptz, ${limit}::integer) AS counts
            `.execute(trx)
            const deleted = deletedByOrgOf(rows[0]?.counts)
            await then(trx, deleted)
            return deleted
        }),
    sweepLogins: (db, tenantId, limit) =>
        transactionKeepingWorkError(db, async (trx) => {
            // As the purge: the tenant alone, transaction-locally, with no role; the function's EXECUTE is its owner's.
            await sql`SELECT set_config('app.current_tenant', ${tenantId}, true)`.execute(trx)
            const { rows } = await sql<{ counts: unknown }>`
                SELECT public.sssb_sweep_logins(${limit}::integer) AS counts
            `.execute(trx)
            return loginSweepCountOf(rows[0]?.counts)
        }),
}

/** The sweep's counts, as the function returns them: one whole number per table (the Data API's text too). */
function loginSweepCountOf(raw: unknown): LoginSweepCount {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('SSSB db: sssb_sweep_logins returned no object of counts')
    }
    const countOf = (table: string): number => {
        const field = (value as Record<string, unknown>)[table]
        const n = typeof field === 'string' ? Number(field) : field
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
            throw new Error(`SSSB db: sssb_sweep_logins returned no count for ${table}`)
        }
        return n
    }
    return {
        cliLoginCodes: countOf('cli_login_codes'),
        deviceLogins: countOf('device_logins'),
        deviceLoginRates: countOf('device_login_rates'),
    }
}

/** The purge's counts by org, as the function returns them: org ids to `{ deleted, others }` (the Data API's text too). */
function deletedByOrgOf(raw: unknown): ReadonlyMap<string, AuditPurgeCount> {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    const counts = new Map<string, AuditPurgeCount>()
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('SSSB db: sssb_purge_audit_events returned no object of counts')
    }
    const countOf = (field: unknown): number => {
        const n = typeof field === 'string' ? Number(field) : field
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
            throw new Error('SSSB db: sssb_purge_audit_events returned a count that is not one for an org')
        }
        return n
    }
    for (const [orgId, entry] of Object.entries(value)) {
        if (typeof entry !== 'object' || entry === null) {
            throw new Error('SSSB db: sssb_purge_audit_events returned a count that is not one for an org')
        }
        const deleted = countOf((entry as Record<string, unknown>)['deleted'])
        const others = countOf((entry as Record<string, unknown>)['others'])
        if (others > deleted) throw new Error('SSSB db: sssb_purge_audit_events counted more others than rows')
        if (deleted > 0) counts.set(orgId, { deleted, others })
    }
    return counts
}

/**
 * The family the framework runs on: its data modules' dialect helpers, and its transports' isolation and tenant scope.
 * Postgres, the one family today; choosing it from the app's declaration arrives with a second.
 */
export const family: DbFamily = postgresFamily
