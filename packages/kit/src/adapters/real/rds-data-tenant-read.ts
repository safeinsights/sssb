import {
    Transaction,
    type CompiledQuery,
    type DatabaseConnection,
    type Dialect,
    type Kysely,
    type QueryResult,
} from 'kysely'
import { readsOnly } from '../../db/reads-only'
import type { DB } from '../../db/schema'
import { runWithTenant } from '../../db/with-tenant'
import { RdsDataUnsupportedError } from './rds-data-codec'
import { asConnection, type RdsDataConnection } from './rds-data-dialect'

/**
 * A read-only `withTenant` over the RDS Data API (safeinsights/sssb#1233). There every statement, begin and commit is an HTTPS
 * call, so a transaction around one read costs four calls for one, and a fifth while the statement is new. Here each
 * statement is ONE call, to `public.sssb_tenant_read` (migration 0048), which takes the tenant's role and scope for its own
 * run and describes the statement itself. So the driver keeps no types for it, and none can go stale.
 *
 * What cannot be read so is read in a read-only transaction instead, with the same answer:
 * - a text with a semicolon in it, an `EXPLAIN` or a `SHOW`, a select of no columns, or a great many parameters;
 * - any read, where the function is missing or not granted to this login. So a server deployed before its migration works;
 * - one that failed in the database, unless it was cancelled or timed out. If it does not fail again, it was the call's doing (an answer over the Data API's limits
 *   once its values are text, say), and a warning says so, since each such read costs the calls of both.
 */

/**
 * What `withTenant` hands read-only work: a `Transaction` by its type, so that a query written for one runs on it, with no
 * transaction behind it. Its statements stand alone (`TenantWork`, ../../ports/db), and those started together run
 * together.
 */
export function tenantReads(db: Kysely<DB>, dialect: Dialect, tenantId: string): Transaction<DB> {
    const executor = db.getExecutor()
    return readsOnly(
        new Transaction<DB>({
            config: { dialect },
            dialect,
            // Asked for by the type alone: a Transaction opens no connection and no transaction of its own.
            driver: dialect.createDriver(),
            executor: executor.withConnectionProvider({
                provideConnection: (consumer, options) =>
                    executor.provideConnection(
                        (connection) => consumer(new TenantReadConnection(db, asConnection(connection), tenantId)),
                        options,
                    ),
            }),
        }),
    )
}

class TenantReadConnection implements DatabaseConnection {
    readonly #db: Kysely<DB>
    readonly #connection: RdsDataConnection
    readonly #tenantId: string

    constructor(db: Kysely<DB>, connection: RdsDataConnection, tenantId: string) {
        this.#db = db
        this.#connection = connection
        this.#tenantId = tenantId
    }

    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
        const read = await this.#connection.readTenant<R>(compiled, this.#tenantId)
        if ('rows' in read) return read
        const result = await runWithTenant(
            this.#db,
            this.#tenantId,
            (trx) => trx.executeQuery(compiled as CompiledQuery<R>),
            { readOnly: true },
        )
        if (read.failed) {
            // Its code or its name: a message can quote a value.
            const { code } = read.failed as { code?: string }
            console.warn(
                `SSSB db: a read-only read failed in one Data API call (${code ?? read.failed.name}) and was made in a transaction`,
            )
        }
        return result
    }

    // eslint-disable-next-line require-yield -- an async generator that refuses before its first chunk
    async *streamQuery(): AsyncIterableIterator<never> {
        throw new RdsDataUnsupportedError('the Data API returns whole result sets (at most 1 MiB); it cannot stream')
    }
}
