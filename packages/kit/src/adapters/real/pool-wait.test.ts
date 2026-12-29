import { EventEmitter } from 'node:events'
import type { Pool, PoolClient } from 'pg'
import pg from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SERVER_TIMEOUT_DEFAULT_MS } from '../../core/server-timeout'
import { createRealDb } from './db'
import { countPoolUse, limitedPool, POOL_WAIT_MS } from './pool-wait'

/**
 * The limit on the wait for a connection (safeinsights/sssb#1330), against a stand-in for `pg`'s pool whose connections
 * the test makes and frees by hand. The same on real Postgres is ./pool-wait.contract.test.ts.
 */

/** pg-pool's queue and its events, as `Pool` sends them, with the making of a connection left to the test. */
class HandPool extends EventEmitter {
    readonly options = { max: 2 }
    readonly queue: ((client: PoolClient) => void)[] = []
    totalCount = 0
    readonly idleCount = 0

    connect(): Promise<PoolClient> {
        this.totalCount = Math.min(this.options.max, this.totalCount + 1)
        return new Promise((resolve) => this.queue.push(resolve))
    }

    /** A connection is made, and goes to the first in the queue. */
    made(): void {
        this.next()
    }

    private next(): void {
        const waiting = this.queue.shift()
        if (waiting === undefined) return
        this.emit('acquire')
        waiting({
            release: () => {
                this.emit('release')
                this.next()
            },
        } as unknown as PoolClient)
    }
}

describe('limitedPool', () => {
    let warned: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
        vi.useFakeTimers()
        warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })
    afterEach(() => {
        warned.mockRestore()
        vi.useRealTimers()
    })

    const make = () => {
        const hand = new HandPool()
        const pool = hand as unknown as Pool
        return { hand, limited: limitedPool(pool, countPoolUse(pool), 1_000) }
    }
    /** What a promise has come to: `waiting`, `connected`, or its error. */
    const watch = (connecting: Promise<unknown>) => {
        const seen: { now: unknown } = { now: 'waiting' }
        connecting.then(
            () => (seen.now = 'connected'),
            (error: unknown) => (seen.now = error),
        )
        return seen
    }
    const full = { name: 'DatabaseUnavailableError', reason: 'timed-out' }

    it('refuses a caller once no connection has changed hands for the limit, and says why once', async () => {
        const { hand, limited } = make()
        const holders = [limited.connect(), limited.connect()]
        hand.made()
        hand.made()
        const [holder] = await Promise.all(holders)
        await vi.advanceTimersByTimeAsync(5_000)
        const third = watch(limited.connect())
        await vi.advanceTimersByTimeAsync(999)
        expect(third.now).toBe('waiting')
        await vi.advanceTimersByTimeAsync(1)
        expect(third.now).toMatchObject(full)
        expect(warned).toHaveBeenCalledTimes(1)
        expect(warned).toHaveBeenCalledWith(expect.stringMatching(/with 2 in use.*withTenant inside another/))

        // Its place in pg-pool's queue costs the next caller nothing: the connection it gets there is passed on.
        const fourth = watch(limited.connect())
        holder!.release()
        await vi.advanceTimersByTimeAsync(0)
        expect(fourth.now).toBe('connected')
        expect(vi.getTimerCount()).toBe(0)
    })

    it('refuses nobody while a connection is being made, however long that takes', async () => {
        const { hand, limited } = make()
        const [first, second, third] = [limited.connect(), limited.connect(), limited.connect()].map(watch)
        await vi.advanceTimersByTimeAsync(40_300)
        hand.made()
        await vi.advanceTimersByTimeAsync(40_300)
        expect([first!.now, second!.now, third!.now]).toEqual(['connected', 'waiting', 'waiting'])
        // The last one made and taken, the pool is full, and the wait counts from here.
        hand.made()
        await vi.advanceTimersByTimeAsync(999)
        expect([second!.now, third!.now]).toEqual(['connected', 'waiting'])
        await vi.advanceTimersByTimeAsync(1)
        expect(third!.now).toMatchObject(full)
    })

    it('refuses nobody behind a slow connection on a pool that has been used before', async () => {
        const { hand, limited } = make()
        for (let i = 0; i < 2; i++) {
            const used = limited.connect()
            hand.made()
            ;(await used).release()
        }
        // Both idled out, and the database has paused since.
        hand.totalCount = 0
        const next = watch(limited.connect())
        await vi.advanceTimersByTimeAsync(5_000)
        expect(next.now).toBe('waiting')
        hand.made()
        await vi.advanceTimersByTimeAsync(0)
        expect(next.now).toBe('connected')
    })

    it('refuses nobody while connections change hands, however long the queue is', async () => {
        const { hand, limited } = make()
        const waited: number[] = []
        // Eight pieces of work of 900 ms, two at a time: the last waits 2,700 ms, with a limit of 1,000.
        const work = Array.from({ length: 8 }, async () => {
            const client = await limited.connect()
            waited.push(Math.round(performance.now()))
            await new Promise((resolve) => setTimeout(resolve, 900))
            client.release()
        })
        const start = Math.round(performance.now())
        hand.made()
        hand.made()
        await vi.advanceTimersByTimeAsync(3_600)
        await Promise.all(work)
        expect(waited.map((at) => at - start)).toEqual([0, 0, 900, 900, 1_800, 1_800, 2_700, 2_700])
        expect(warned).not.toHaveBeenCalled()
    })

    it('answers a caller the pool left waiting when it ended, and then lets the process go', async () => {
        const { hand, limited } = make()
        const left = watch(limited.connect())
        // pg-pool drops its connections, and never answers its queue.
        hand.totalCount = 0
        await vi.advanceTimersByTimeAsync(1_000)
        expect(left.now).toMatchObject(full)
        expect(vi.getTimerCount()).toBe(0)
    })
})

it('the limit leaves a server at its default time limit room to answer, and is past the longest resume measured', () => {
    expect(POOL_WAIT_MS).toBeGreaterThan(15_000)
    expect(POOL_WAIT_MS).toBeLessThanOrEqual(SERVER_TIMEOUT_DEFAULT_MS - 10_000)
})

describe('a pg without getTransactionStatus', () => {
    it('is said once, when the pool is made, and the installed one has it', () => {
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const prototype = pg.Client.prototype as Partial<pg.Client>
        const own = Object.getOwnPropertyDescriptor(prototype, 'getTransactionStatus')!
        const open = () => createRealDb('postgres://u:p@db.internal:5432/app', { mode: 'disable' })
        try {
            open()
            expect(warned).not.toHaveBeenCalled()
            delete prototype.getTransactionStatus
            open()
            expect(warned).toHaveBeenCalledTimes(1)
            expect(warned).toHaveBeenCalledWith(expect.stringContaining('no getTransactionStatus'))
        } finally {
            Object.defineProperty(prototype, 'getTransactionStatus', own)
            warned.mockRestore()
        }
    })
})
