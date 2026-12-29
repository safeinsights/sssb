import type { PostgresPool } from 'kysely'
import type { Pool, PoolClient } from 'pg'
import { DatabaseUnavailableError } from '../../ports/errors'

/**
 * How long a caller waits on a full `pg` pool that has stopped before it is refused (safeinsights/sssb#1330): 18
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
    /** How many of the pool's connections are checked out. */
    inUse: number
    /** When a connection was last taken or given back, on `performance.now()`'s clock. */
    movedAt: number
}

/** Counts a pool's use from here on: called once, when the pool is made. */
export function countPoolUse(pool: Pool): PoolUse {
    const use: PoolUse = { inUse: 0, movedAt: 0 }
    const moved = (by: 1 | -1) => () => {
        use.inUse += by
        use.movedAt = performance.now()
    }
    pool.on('acquire', moved(1))
    pool.on('release', moved(-1))
    return use
}

/**
 * The pool, whose callers are refused with a `DatabaseUnavailableError` once they have waited `waitMs` in which no
 * connection was taken or given back. Nothing of theirs has run then: they never had a connection.
 *
 * Only a pool that has stopped is limited. pg-pool serves its queue in order, so while connections change hands every
 * caller gets one in time, and a long queue in a process with no 30-second limit (a job's build) is waited out as pg-pool
 * alone would. Nor is anyone refused while a connection is being made: a first handshake that wakes a paused cluster can
 * take longer than any limit that fits in a request, which is why this is not pg-pool's `connectionTimeoutMillis`, which
 * limits that too. Making one ends in its being taken, so the wait counts from there.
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

/**
 * The timer holds the process open while a caller waits: a script whose connections all died in use has nothing else that
 * would, and would exit in the middle of its work. pg-pool never answers the queue of a pool that has ended, so a caller
 * left in it is refused here too, at the limit.
 */
async function connectWithin(pool: Pool, use: PoolUse, waitMs: number): Promise<PoolClient> {
    const asked = performance.now()
    const connecting = pool.connect()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refused = new Promise<never>((_resolve, reject) => {
        const lookIn = (delay: number) => {
            timer = setTimeout(() => {
                // pg-pool counts a connection from when it starts to make it.
                const beingMade = pool.totalCount - pool.idleCount - use.inUse
                if (beingMade > 0) return lookIn(waitMs)
                const left = Math.max(asked, use.movedAt) + waitMs - performance.now()
                if (left > 0) return lookIn(Math.ceil(left))
                reject(poolStopped(use.inUse, waitMs))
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

/** Says in the server's log what probably stopped the pool, and makes the error its caller gets. */
function poolStopped(inUse: number, waitMs: number): DatabaseUnavailableError {
    const waited = `no database connection was given back in ${waitMs} ms, with ${inUse} in use`
    console.warn(
        `SSSB db: ${waited}, so a caller waiting for one was refused: look for a withTenant inside another, which holds ` +
            'one connection while it waits for a second, then for a statement or a transaction that runs that long',
    )
    return new DatabaseUnavailableError('timed-out', `SSSB db: ${waited}`)
}
