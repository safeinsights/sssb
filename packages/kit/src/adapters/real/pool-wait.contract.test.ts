import { randomUUID } from 'node:crypto'
import { createServer, connect as connectSocket, type AddressInfo, type Server } from 'node:net'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, test, vi } from 'vitest'
import type { DB } from '../../db/schema'
import type { DbPort } from '../../ports/db'
import { DatabaseUnavailableError } from '../../ports/errors'
import { mapPortError } from '../../server-lib/route-respond'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'

/**
 * A full `pg` pool on real Postgres (safeinsights/sssb#1330): the port refuses a caller within its limit, where pg-pool
 * alone would hold it for ever. ./pool-wait.test.ts has the arithmetic, on a clock of its own.
 */

const DATABASE = 'sssb_pool_wait'
const TENANT = randomUUID()
/** The pool's size (`POOL_MAX`, ./db.ts). */
const POOL = 5
const WAIT_MS = 1_000

let server: ContractServer
let db: DbPort
let warned: ReturnType<typeof vi.spyOn>

beforeAll(async () => {
    server = await startContractServer('pool-wait')
    await server.recreateDatabase(DATABASE)
    const owner = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await owner.migrateToLatest()
    await owner.getDb().insertInto('tenants').values({ id: TENANT, slug: 'harbor', name: 'Harbor' }).execute()
    await owner.getDb().destroy()
})
afterAll(() => server?.stop())
beforeEach(() => {
    db = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL, WAIT_MS)
    warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
    warned.mockRestore()
    await db.getDb().destroy()
})

const ask = (on: Kysely<DB>) => on.selectFrom('tenants').select('slug').execute()

/** `POOL` transactions that each hold a connection, and, once all do, run `then` with their place among them. */
async function fill(then: (place: number) => Promise<unknown>): Promise<Promise<unknown>[]> {
    let held = 0
    let open = () => {}
    const all = new Promise<void>((resolve) => (open = resolve))
    const holders = Array.from({ length: POOL }, (_, place) =>
        db.withTenant(TENANT, async (trx) => {
            await trx.selectFrom('dockets').select('id').execute()
            held += 1
            if (held === POOL) open()
            await all
            return then(place)
        }),
    )
    for (const holder of holders) holder.catch(() => undefined)
    await all
    return holders
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

describe('a full pool', () => {
    test('refuses one more caller within the limit, as a 503, and serves the next once a connection is free', async () => {
        let letGo = () => {}
        const released = new Promise<void>((resolve) => (letGo = resolve))
        const holders = await fill(() => released)
        const asked = performance.now()
        const error = await ask(db.getDb()).catch((thrown: unknown) => thrown)
        const waited = performance.now() - asked
        expect(error).toBeInstanceOf(DatabaseUnavailableError)
        expect(waited).toBeGreaterThanOrEqual(WAIT_MS - 1)
        expect(waited).toBeLessThan(WAIT_MS * 3)
        const answer = mapPortError(error)!
        expect([answer.status, answer.headers.get('retry-after')]).toEqual([503, '5'])
        expect(await answer.json()).toEqual({ error: 'database-unavailable', reason: 'timed-out' })
        expect(warned).toHaveBeenCalledWith(expect.stringContaining('look for a withTenant inside another'))
        letGo()
        await Promise.all(holders)
        expect(await ask(db.getDb())).toEqual([{ slug: 'harbor' }])
    })

    test('of nested transactions that all wait for each other lets every one go, and then answers', async () => {
        const holders = await fill(() => db.withTenant(TENANT, async () => 'nested'))
        const outcomes = await Promise.allSettled(holders)
        const refused = outcomes.filter((outcome) => outcome.status === 'rejected')
        // All five as a rule. One refused a moment before the rest may free its connection in time for them.
        expect(refused.length).toBeGreaterThan(0)
        for (const { reason } of refused) expect(reason).toMatchObject({ name: 'DatabaseUnavailableError' })
        expect(await ask(db.getDb())).toEqual([{ slug: 'harbor' }])
    })

    test('of nested transactions that asked at different times refuses the first, whose connection serves the rest', async () => {
        const holders = await fill(async (place) => {
            await pause(place * 150)
            return db.withTenant(TENANT, async () => 'nested')
        })
        const outcomes = await Promise.allSettled(holders)
        expect(outcomes.map((outcome) => outcome.status)).toEqual([
            'rejected',
            ...Array.from({ length: POOL - 1 }, () => 'fulfilled'),
        ])
    })
})

/** A way to the database whose every new connection waits `delayMs` before a byte passes, as a waking cluster's does. */
async function slowDoor(delayMs: number): Promise<{ door: Server; url: string }> {
    const target = new URL(server.urlFor(DATABASE))
    const [host, port] = [target.hostname, Number(target.port)]
    const door = createServer((near) => {
        near.on('error', () => undefined)
        near.pause()
        setTimeout(() => {
            const far = connectSocket(port, host)
            far.on('error', () => near.destroy())
            near.on('close', () => far.destroy())
            near.pipe(far).pipe(near)
        }, delayMs)
    })
    await new Promise<void>((resolve) => door.listen(0, '127.0.0.1', resolve))
    target.hostname = '127.0.0.1'
    target.port = String((door.address() as AddressInfo).port)
    return { door, url: target.toString() }
}

test('a first connection that takes longer than the limit is waited for, by its caller and by those behind it', async () => {
    const { door, url } = await slowDoor(WAIT_MS * 2.5)
    const slow = createRealDb(url, CONTRACT_SSL, WAIT_MS)
    try {
        const answers = await Promise.all(Array.from({ length: POOL * 2 }, () => ask(slow.getDb())))
        expect(answers).toHaveLength(POOL * 2)
        expect(warned).not.toHaveBeenCalled()
    } finally {
        await slow.getDb().destroy()
        door.close()
    }
})
