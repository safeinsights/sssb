import { readFileSync } from 'node:fs'
import type { ConnectionOptions } from 'node:tls'
import { Kysely, PostgresDialect, type PostgresPool, type PostgresPoolClient } from 'kysely'
import { Client, Pool, types, type CustomTypesConfig, type PoolClient } from 'pg'
import { processState } from '../../core/process-state'
import type { DB } from '../../db/schema'
import { measureDatabaseCall } from '../../observability/request-timing-probe'
import type { DbPort } from '../../ports/db'
import { warnOpenTransaction } from '../open-transaction'
import { refuseQueryTimeoutInUrl, refuseTlsInUrl, type DatabaseSsl } from './database-transport'
import { dbPortFor } from './db-port'
import { countPoolUse, limitedPool, POOL_WAIT_MS, type PoolUse } from './pool-wait'

/**
 * A Postgres `date` is a calendar day — no time, no zone — and it reaches application code as the wire
 * string (`'2026-10-03'`), never a JS `Date`. `pg`'s default parser builds `new Date(y, m, d)`: LOCAL
 * midnight in whatever zone the server process runs in, which east of UTC is still the previous day
 * once read back as UTC. There is no zone-safe `Date` to build from a value that was never an instant,
 * so none is built. The schema types every `date` column as `string`, and this is what makes that true.
 *
 * `date[]` is parsed as a text array, so an array of days is an array of strings (its own default
 * rebuilds each element with the same local-midnight `Date`). The fake adapter configures pglite
 * identically (`openPglite`, ../fake/pglite-dialect.ts), and the fixture's `due_on` proof pins both.
 *
 * Scoped to THIS adapter's pool rather than `types.setTypeParser`, which would rewrite the parser for
 * every `pg` client in the process, from whichever module happened to be imported first.
 */
type Oid = Parameters<typeof types.getTypeParser>[0]
// pg-types' `TypeId` enum names scalar types only, so the two array OIDs are cast into it.
const DATE_ARRAY_OID = 1182 as Oid
const TEXT_ARRAY_OID = 1009 as Oid
const pgTypes: CustomTypesConfig = {
    getTypeParser: (oid, format = 'text') => {
        if (format === 'text' && oid === types.builtins.DATE) return (value: string) => value
        if (format === 'text' && oid === DATE_ARRAY_OID) return types.getTypeParser(TEXT_ARRAY_OID, format)
        return types.getTypeParser(oid, format)
    },
}

/**
 * AUTHORED — CUTOVER (`cloud-accounts`, `db-tls`): typechecked, never run against Aurora. The migrator
 * Lambda and the app share this adapter. The server's connection details come from DATABASE_URL (Secrets
 * Manager-injected in deployed environments); the migrator builds its URL from the secret (./migrate-handler.ts).
 * This is the default transport (`DATABASE_TRANSPORT=pg`), for a Lambda inside the database's VPC; the RDS Data API
 * one is ./db-data-api.ts.
 *
 * `ssl` is the connection's TLS, always given, never left to the URL or to `pg`'s own defaults (which, with no
 * `sslmode` in the URL and no PGSSLMODE, are no TLS at all): the deployment's `databaseSsl()`
 * (./database-transport.ts), or `{ mode: 'disable' }` for a server that has none, as a contract run's.
 *
 * `poolWaitMs` is how long a caller waits on a full pool that has stopped (./pool-wait.ts): a test's to shorten.
 */
export function createRealDb(databaseUrl: string, ssl: DatabaseSsl, poolWaitMs = POOL_WAIT_MS): DbPort {
    return dbPortOver(openPool(databaseUrl, ssl), poolWaitMs)
}

/** The most connections one pool opens. A server has one pool (`createServerDb`), so it is the server's bound too. */
const POOL_MAX = 5

/** A pool, and what its callers' wait is judged by (./pool-wait.ts). */
interface OpenPool {
    readonly pool: Pool
    readonly use: PoolUse
}

function openPool(databaseUrl: string, ssl: DatabaseSsl): OpenPool {
    refuseTlsInUrl(databaseUrl)
    refuseQueryTimeoutInUrl(databaseUrl)
    warnWithoutTransactionStatus()
    const pool = new Pool({ connectionString: databaseUrl, ssl: pgSslOptions(ssl), max: POOL_MAX, types: pgTypes })
    // Every client gets its own listener as it connects, for its whole life, idle or checked out.
    pool.on('connect', (client) => client.on('error', logConnectionError))
    // pg-pool re-emits an IDLE client's error on the pool. The client's listener above has logged it, and
    // any other error the pool emits (a failed connect, a client being removed) has already reached the
    // caller that asked for it, so this listener exists only so the event is not an uncaught exception.
    pool.on('error', () => undefined)
    return { pool, use: countPoolUse(pool) }
}

const dbPortOver = ({ pool, use }: OpenPool, poolWaitMs: number, end?: () => Promise<void>): DbPort =>
    dbPortFor(
        new Kysely<DB>({ dialect: new PostgresDialect({ pool: timedPool(limitedPool(pool, use, poolWaitMs), end) }) }),
    )

/** A pool every copy of the kit in the process shares, and how many handles are open over it. */
interface SharedPool extends OpenPool {
    handles: number
}

/**
 * `createRealDb` for a server's own ports (./index.ts), over the process's ONE pool for these connection settings.
 * Next's bundler loads this module once for pages and once for route handlers (../../core/process-state.ts), and a pool
 * each would open twice `POOL_MAX` connections and repeat the first one's handshake (safeinsights/sssb#1253). What is
 * shared is the raw `pg` pool and the count of its use: each copy keeps its own Kysely and port over it, so its own
 * error classes, timing and limit on the wait. The contract tests and the migrator make and end pools of their own, with
 * `createRealDb`.
 *
 * Why this handle may be kept on the process where others may not: `pg` is external to the bundle
 * (`serverExternalPackages`), so both copies load one `pg`, and what the pool holds of the copy that made it (the
 * listeners, the `date` parser, the TLS options) reaches only `pg`, `console`, that count and values fixed when it was
 * made.
 * A tenant's scope ends with its transaction (../../db/with-tenant.ts), and a connection whose rollback failed, or was
 * never sent (`leftInTransaction`), is closed, so a connection passes between the copies as it passes between two requests.
 *
 * Different settings get different pools. Destroying one copy's Kysely (a script's last act) closes that handle, and
 * the pool ends with the last one, so neither copy can end it under the other. Under `next dev` a reloaded copy finds the
 * pool still open; its earlier self never closed its handle, so there the pool lives as long as the process.
 * docs/decisions/2026-12-28-one-pg-pool-per-server.md, in SSSB's repository, has the counts.
 */
export function createServerDb(databaseUrl: string, ssl: DatabaseSsl, poolWaitMs = POOL_WAIT_MS): DbPort {
    const pools = processState('pg-pools:v2', () => new Map<string, SharedPool>())
    // The settings as given, the password among them: the pool holds the same URL, and the process its environment.
    const settings = JSON.stringify([databaseUrl, ssl.mode, ssl.mode === 'disable' ? null : (ssl.rootCert ?? null)])
    let shared = pools.get(settings)
    if (shared === undefined) pools.set(settings, (shared = { ...openPool(databaseUrl, ssl), handles: 0 }))
    const held = shared
    held.handles += 1
    // Called once per handle: Kysely's driver ends its pool once, however often it is destroyed.
    return dbPortOver(held, poolWaitMs, async () => {
        held.handles -= 1
        if (held.handles > 0) return
        pools.delete(settings)
        await held.pool.end()
    })
}

/**
 * Whether a connection on its way back to the pool still has a transaction open (../open-transaction.ts says how it comes
 * to), by the status Postgres sends with every answer. Such a one is closed, which rolls the transaction back, and never
 * handed to the next query, which would run in it, as its role and in its tenant.
 */
function leftInTransaction(client: PostgresPoolClient): boolean {
    const status = (client as Partial<Pick<PoolClient, 'getTransactionStatus'>>).getTransactionStatus?.()
    if (status !== 'T' && status !== 'E') return false
    warnOpenTransaction('it was closed, which rolls the transaction back')
    return true
}

/**
 * Says so when the installed `pg` cannot tell `leftInTransaction` what it asks, as a version a package-manager override
 * brings may not: the check would then pass every connection. Asked when a pool is made, so once for a server's.
 */
function warnWithoutTransactionStatus(): void {
    if (typeof (Client.prototype as Partial<Client>).getTransactionStatus === 'function') return
    console.warn(
        'SSSB db: the installed pg has no getTransactionStatus, so a connection that comes back with its transaction ' +
            'still open is not closed, and the next query runs in it: use the version of pg that @sssb/kit depends on',
    )
}

/**
 * The pool as Kysely sees it, with every acquire and every query timed for the request-timing line
 * (`@sssb/kit/observability/request-timing`, which does nothing until an app starts it). Kysely sends `begin`,
 * `commit` and `rollback` as queries, so they are timed with the statements. Each call is timed against the request
 * current when it starts: a pooled connection's socket keeps the async context of the request that opened it, so
 * nothing is read from its events. A cursor (a streamed query) passes through untimed; SSSB streams none.
 * A connection released with its transaction open is closed (`leftInTransaction`).
 * `end` is what closing this handle does: ending the pool, unless the pool is shared (`createServerDb`).
 */
export function timedPool(pool: PostgresPool, end = () => pool.end()): PostgresPool {
    // One wrapper per client, so Kysely's own map from a client to its connection keeps finding it.
    const wrapped = new WeakMap<PostgresPoolClient, PostgresPoolClient>()
    const timedClient = (client: PostgresPoolClient): PostgresPoolClient => {
        const known = wrapped.get(client)
        if (known !== undefined) return known
        const query = client.query.bind(client) as (...args: unknown[]) => unknown
        const timed = {
            query: (...args: unknown[]) =>
                typeof args[0] === 'string'
                    ? measureDatabaseCall('statement', async () => query(...args))
                    : query(...args),
            release: (discard?: boolean) => client.release(discard === true || leftInTransaction(client)),
        } as PostgresPoolClient
        // Kysely reads the backend's pid from the client, as `pg` sets it once connected.
        Object.defineProperty(timed, 'processID', { get: () => client.processID, enumerable: true })
        wrapped.set(client, timed)
        return timed
    }
    return {
        options: pool.options,
        ...(pool.Client === undefined ? {} : { Client: pool.Client }),
        connect: async () => timedClient(await measureDatabaseCall('acquire', () => pool.connect())),
        end,
    }
}

/**
 * A pooled connection the server ended: a failover, a reboot, an idle-session timeout, a socket dropped
 * while the Lambda sat frozen between invocations. pg reports it as an 'error' EVENT on the client, and an
 * event with no listener is an uncaught exception, which crashes the process: between requests if the
 * connection was idle, in the middle of one if a transaction held it. pg-pool listens to idle clients only,
 * and Kysely adds no listener to the client it checks out, which it does for every transaction, every
 * `withTenant` and the migrator's run. So every client gets this listener. If a query or transaction was
 * using the connection, that query fails with its own error as usual. Either way, the pool drops the dead
 * client and the next query opens a fresh one.
 *
 * Logged with `console.warn`, which reaches CloudWatch in Lambda. SSSB has no logger port, and Sentry is
 * loaded only when a DSN is configured (../sentry/init.ts), so the adapter does not import it. Only the
 * error's code and message are logged (57P01 is "terminating connection due to administrator command").
 * They carry no credentials, unlike the error object itself, whose `client` holds the password. The Data
 * API transport has no such pool: it speaks HTTPS through the SDK, whose failures reject the call that
 * made them.
 */
function logConnectionError(error: Error & { code?: string }): void {
    console.warn(`SSSB db: a pooled database connection ended (${error.code ?? 'no code'}: ${error.message})`)
}

/**
 * What `pg` hands `tls.connect` for a mode. `verify-full` is `rejectUnauthorized`, which checks the chain, and Node's
 * default `checkServerIdentity`, which checks the certificate names the host: `pg` sets `servername` to the URL's host
 * when it is a name, so a name in the URL is matched against the certificate's names, and an IP address only against
 * its IP addresses. With a root file, its certificates are the only roots this connection trusts.
 */
export function pgSslOptions(ssl: DatabaseSsl): false | ConnectionOptions {
    if (ssl.mode === 'disable') return false
    if (ssl.rootCert === undefined) return { rejectUnauthorized: true }
    let ca: string
    try {
        ca = readFileSync(ssl.rootCert, 'utf8')
    } catch (error) {
        throw new Error(`SSSB db: cannot read the database's root certificates at ${ssl.rootCert}`, { cause: error })
    }
    // Node takes an empty `ca` as no `ca`, and trusts its own roots instead: an empty or truncated file would quietly
    // widen what this connection trusts. A file with no certificate in it is refused.
    if (!ca.includes('-----BEGIN CERTIFICATE-----')) {
        throw new Error(`SSSB db: the database's root certificate file at ${ssl.rootCert} holds no PEM certificate`)
    }
    return { rejectUnauthorized: true, ca }
}
