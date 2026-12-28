import type { PostgresPool } from 'kysely'
import type { Pool, PoolClient } from 'pg'
import { DatabaseUnavailableError } from '../../ports/errors'

/**
 * How long a caller waits for a connection of a full `pg` pool before it is refused (safeinsights/sssb#1330): 18
 * seconds, as long as a Data API call waits for a resuming cluster (`RESUME_BUDGET_MS`, ./rds-data-resume.ts), and for
 * the same reason. It leaves 12 of the 30 seconds a server function has by default, and CloudFront waits for an answer
 * whatever the function's limit is (`params.server.timeoutSeconds`), so this one does not follow it.
 *
 * pg-pool waits for ever, and work that holds a connection while it asks for another (a `withTenant` inside a
 * `withTenant`) can then stop a server for good: five such, on a pool of five, each wait for one of the others.
 */
export const POOL_WAIT_MS = 18_000

/** What {@link limitedPool} knows of a pool that pg-pool's own counts do not say. Plain data, shared with the pool. */
export interface PoolUse {
    /** How many of the pool's connections are checked out. pg-pool's `totalCount` counts those still being made too. */
    inUse: number
    /** When the pool last finished making a connection, on `performance.now()`'s clock. */
    connectedAt: number
}

/** Counts a pool's use from here on: called once, when the pool is made. */
export function countPoolUse(pool: Pool): PoolUse {
    const use: PoolUse = { inUse: 0, connectedAt: 0 }
    pool.on('connect', () => void (use.connectedAt = performance.now()))
    pool.on('acquire', () => void (use.inUse += 1))
    pool.on('release', () => void (use.inUse -= 1))
    return use
}

/**
 * The pool, whose callers are refused with a `DatabaseUnavailableError` once they have waited `waitMs` with every
 * connection in use. Nothing of theirs has run then: they never had a connection.
 *
 * Only that wait is limited. pg-pool's own `connectionTimeoutMillis` limits the making of a connection too, and would
 * refuse a request whose first handshake wakes a paused cluster, which can take longer than any limit that fits in a
 * request. Here no one is refused while a connection is being made, and the wait counts from when the last one was.
 *
 * pg-pool cannot take a caller out of its queue, so a refused one keeps its place, and gives the connection it gets
 * there back at once.
 */
export function limitedPool(pool: Pool, use: PoolUse, waitMs: number): PostgresPool {
    const { Client }: PostgresPool = pool
    return {
        options: pool.options,
        ...(Client === undefined ? {} : { Client }),
        connect: () => connectWithin(pool, use, waitMs),
        end: () => pool.end(),
    }
}

async function connectWithin(pool: Pool, use: PoolUse, waitMs: number): Promise<PoolClient> {
    const asked = performance.now()
    const connecting = pool.connect()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refused = new Promise<never>((_resolve, reject) => {
        const lookIn = (delay: number) => {
            timer = setTimeout(() => {
                // A connection is being made, for this caller or for one before it.
                if (use.inUse < pool.options.max) return lookIn(waitMs)
                const left = Math.max(asked, use.connectedAt) + waitMs - performance.now()
                if (left > 0) return lookIn(Math.ceil(left))
                reject(poolFull(pool.options.max, waitMs))
            }, delay)
        }
        lookIn(waitMs)
    })
    try {
        return await Promise.race([connecting, refused])
    } catch (error) {
        connecting.then(
            (client) => client.release(),
            () => undefined,
        )
        throw error
    } finally {
        clearTimeout(timer)
    }
}

/** Says in the server's log what probably filled the pool, and makes the error its caller gets. */
function poolFull(max: number, waitMs: number): DatabaseUnavailableError {
    const waited = `no database connection came free in ${waitMs} ms, with all ${max} of the pool in use`
    console.warn(
        `SSSB db: ${waited}: look for a withTenant inside another, which holds one connection while it waits for a ` +
            'second, then for slow statements, or more work at once than the pool can serve',
    )
    return new DatabaseUnavailableError('throttled', `SSSB db: ${waited}`)
}
