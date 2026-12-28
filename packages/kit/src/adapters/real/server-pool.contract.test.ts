import { randomUUID } from 'node:crypto'
import { AbortedTransactionError, CommittedTransactionError, type Kysely, sql, type Transaction } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { forgetProcessState } from '../../core/process-state'
import type { DbPort } from '../../ports/db'
import type { DB } from '../../db/schema'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'

/**
 * One pool per server process under the `pg` transport (`createServerDb`, ./db.ts; safeinsights/sssb#1253), counted by
 * the database. Next's bundler loads the kit once for pages and once for route handlers; here `vi.resetModules()` makes
 * the second copy, and `pg`, which Vitest leaves outside its module graph as Next leaves it outside its own, stays one.
 * That Next's production build does the same is a run recorded in
 * docs/decisions/2026-12-28-one-pg-pool-per-server.md, not repeated here.
 */

const DATABASE = 'sssb_server_pool'
const TENANTS = { harbor: randomUUID(), lakeside: randomUUID() }

let server: ContractServer
let admin: Kysely<DB>

beforeAll(async () => {
    server = await startContractServer('server-pool')
    await server.recreateDatabase(DATABASE)
    admin = server.connectAsSuperuser(DATABASE)
    const { createRealDb } = await import('./db')
    const owner = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await owner.migrateToLatest()
    await owner.getDb().destroy()
    for (const [slug, id] of Object.entries(TENANTS)) {
        await sql`INSERT INTO tenants (id, slug, name) VALUES (${id}, ${slug}, ${slug})`.execute(admin)
        await sql`
            WITH org AS (
                INSERT INTO organizations (tenant_id, slug, name) VALUES (${id}, 'depot', ${slug}) RETURNING id
            )
            INSERT INTO dockets (tenant_id, org_id, label, body, created_by_user_id)
            SELECT ${id}, id, ${slug}, '', 'user_fixture' FROM org
        `.execute(admin)
    }
})
afterAll(() => server?.stop())
beforeEach(() => forgetProcessState())

/** The server's URL under an application name of the test's own, by which the database tells its connections apart. */
function namedUrl(name: string): string {
    const url = new URL(server.urlFor(DATABASE))
    url.searchParams.set('application_name', name)
    return url.toString()
}

/** `createServerDb` from a copy of the module of its own, as each of Next's two graphs has. */
async function copyOf(url: string, poolWaitMs?: number): Promise<DbPort> {
    vi.resetModules()
    return (await import('./db')).createServerDb(url, CONTRACT_SSL, poolWaitMs)
}

async function backends(name: string): Promise<number[]> {
    const { rows } = await sql<{ pid: number }>`
        SELECT pid FROM pg_stat_activity WHERE application_name = ${name} ORDER BY pid
    `.execute(admin)
    return rows.map((row) => row.pid)
}

const backendOf = async (db: DbPort) =>
    (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db.getDb())).rows[0]!.pid

/** The dockets a tenant's transaction sees, with no filter but row-level security, and the backend it ran on. */
const docketsIn = (db: DbPort, tenantId: string) =>
    db.withTenant(tenantId, async (trx) => {
        const dockets = await trx.selectFrom('dockets').select('label').execute()
        const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx)
        return { labels: dockets.map((docket) => docket.label), pid: rows[0]!.pid }
    })

/** What a connection holds outside a transaction: the role it acts as, and the tenant setting. */
const scopeOf = async (db: DbPort) =>
    (
        await sql<{ role: string; tenant: string | null; pid: number }>`
            SELECT current_user::text AS role, NULLIF(current_setting('app.current_tenant', true), '') AS tenant,
                pg_backend_pid() AS pid
        `.execute(db.getDb())
    ).rows[0]!

describe('two copies of the kit in one server process', () => {
    test('one connection serves both, and at most five are open under load', async () => {
        const name = `one-${randomUUID()}`
        const [routes, pages] = [await copyOf(namedUrl(name)), await copyOf(namedUrl(name))]
        expect(pages.getDb()).not.toBe(routes.getDb())
        const pid = await backendOf(routes)
        expect(await backendOf(pages)).toBe(pid)
        expect(await backends(name)).toEqual([pid])

        const slow = (db: DbPort) => sql`SELECT pg_sleep(0.05)`.execute(db.getDb())
        await Promise.all(Array.from({ length: 24 }, (_, i) => slow(i % 2 ? routes : pages)))
        expect(await backends(name)).toHaveLength(5)

        // Closing one copy's handle leaves the other's working, and the last one ends the pool.
        await routes.getDb().destroy()
        expect(await backends(name)).toHaveLength(5)
        expect(await backendOf(pages)).toBeTypeOf('number')
        await pages.getDb().destroy()
        await vi.waitFor(async () => expect(await backends(name)).toEqual([]))

        // A handle made after that has a pool that works.
        const later = await copyOf(namedUrl(name))
        expect(await backendOf(later)).toBeTypeOf('number')
        await later.getDb().destroy()
    })

    test('a copy that joins once the other holds every connection is refused one within the limit', async () => {
        const url = namedUrl(`full-${randomUUID()}`)
        const routes = await copyOf(url)
        let letGo = () => {}
        const released = new Promise<void>((resolve) => (letGo = resolve))
        const held = Array.from({ length: 5 }, () => Promise.withResolvers<void>())
        const holders = held.map(({ resolve }) =>
            routes.withTenant(TENANTS.harbor, async () => {
                resolve()
                await released
            }),
        )
        await Promise.all(held.map(({ promise }) => promise))
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const pages = await copyOf(url, 500)
        try {
            await expect(backendOf(pages)).rejects.toMatchObject({
                name: 'DatabaseUnavailableError',
                message: expect.stringContaining('with 5 in use'),
            })
        } finally {
            warned.mockRestore()
            letGo()
        }
        await Promise.all(holders)
        expect(await backendOf(pages)).toBeTypeOf('number')
        await Promise.all([routes.getDb().destroy(), pages.getDb().destroy()])
    })

    test('different settings get different pools', async () => {
        const [first, second] = [`first-${randomUUID()}`, `second-${randomUUID()}`]
        const [one, other] = [await copyOf(namedUrl(first)), await copyOf(namedUrl(second))]
        await Promise.all([backendOf(one), backendOf(other)])
        expect(await backends(first)).toHaveLength(1)
        expect(await backends(second)).toHaveLength(1)
        await one.getDb().destroy()
        expect(await backendOf(other)).toBeTypeOf('number')
        await other.getDb().destroy()
    })

    test('a tenant’s scope stays in its transaction when the other copy takes the connection next', async () => {
        const name = `scope-${randomUUID()}`
        const [routes, pages] = [await copyOf(namedUrl(name)), await copyOf(namedUrl(name))]
        const clean = await scopeOf(pages)
        expect(clean.tenant).toBeNull()
        const failed = new Error('the work failed')

        for (const end of ['commit', 'rollback'] as const) {
            // One request at a time, so every step runs on the one connection: its pid says so.
            const mine = await docketsIn(routes, TENANTS.harbor)
            expect(mine).toEqual({ labels: ['harbor'], pid: clean.pid })
            if (end === 'rollback') {
                await expect(
                    routes.withTenant(TENANTS.harbor, async () => {
                        throw failed
                    }),
                ).rejects.toBe(failed)
            }
            expect(await scopeOf(pages)).toEqual(clean)
            expect(await docketsIn(pages, TENANTS.lakeside)).toEqual({ labels: ['lakeside'], pid: clean.pid })
        }
        expect(await backends(name)).toEqual([clean.pid])

        // Both copies at once, over the five connections: each transaction sees its own tenant alone.
        const seen = await Promise.all(
            Array.from({ length: 60 }, (_, i) =>
                i % 2 ? docketsIn(routes, TENANTS.harbor) : docketsIn(pages, TENANTS.lakeside),
            ),
        )
        seen.forEach(({ labels }, i) => expect(labels).toEqual([i % 2 ? 'harbor' : 'lakeside']))
        await Promise.all([routes.getDb().destroy(), pages.getDb().destroy()])
    })

    test('a connection that dies mid-transaction is closed, never handed to the other copy', async () => {
        const name = `broken-${randomUUID()}`
        const [routes, pages] = [await copyOf(namedUrl(name)), await copyOf(namedUrl(name))]
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            let broken = 0
            await expect(
                routes.withTenant(TENANTS.harbor, async (trx) => {
                    broken = (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx)).rows[0]!.pid
                    await sql`SELECT pg_terminate_backend(${broken}::integer)`.execute(admin)
                    await trx.selectFrom('dockets').select('label').execute()
                }),
            ).rejects.toThrow()
            const next = await scopeOf(pages)
            expect(next.pid).not.toBe(broken)
            expect(next.tenant).toBeNull()
        } finally {
            warned.mockRestore()
        }
        await Promise.all([routes.getDb().destroy(), pages.getDb().destroy()])
    })

    test('a connection released with its transaction open is closed, and its work rolled back', async () => {
        const name = `open-${randomUUID()}`
        const [routes, pages] = [await copyOf(namedUrl(name)), await copyOf(namedUrl(name))]
        const relabel = (trx: Transaction<DB>, label: string) =>
            trx.updateTable('dockets').set({ label }).executeTakeFirstOrThrow()
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            // Each work throws an error of ANOTHER transaction's, which Kysely reads as this one's end.
            const nested = routes.withTenant(TENANTS.harbor, async (trx) => {
                await relabel(trx, 'nested')
                await routes.withTenant(TENANTS.harbor, async (inner) => {
                    await sql`SELECT 1 / 0`.execute(inner).catch(() => undefined)
                })
            })
            await expect(nested).rejects.toBeInstanceOf(AbortedTransactionError)
            let finished: Transaction<DB> | undefined
            await routes.withTenant(TENANTS.harbor, async (trx) => void (finished = trx))
            const stale = routes.withTenant(TENANTS.harbor, async (trx) => {
                await relabel(trx, 'stale')
                await relabel(finished!, 'stale')
            })
            await expect(stale).rejects.toBeInstanceOf(CommittedTransactionError)
            // The same with a statement of its own failed before, which leaves the transaction open in its failed state.
            const aborted = routes.withTenant(TENANTS.harbor, async (trx) => {
                await sql`SELECT 1 / 0`.execute(trx).catch(() => undefined)
                await relabel(finished!, 'aborted')
            })
            await expect(aborted).rejects.toBeInstanceOf(CommittedTransactionError)
            // And with one of its own still running, and another waiting for it.
            const lost: Promise<unknown>[] = []
            const busy = routes.withTenant(TENANTS.harbor, async (trx) => {
                lost.push(sql`SELECT pg_sleep(5)`.execute(trx), relabel(trx, 'busy'))
                for (const query of lost) query.catch(() => undefined)
                await sql`SELECT pg_sleep(0.05)`.execute(admin)
                await relabel(finished!, 'busy')
            })
            await expect(busy).rejects.toBeInstanceOf(CommittedTransactionError)
            for (const { status } of await Promise.allSettled(lost)) expect(status).toBe('rejected')
            expect(warned).toHaveBeenCalledTimes(4)
            expect(warned).toHaveBeenCalledWith(expect.stringContaining('transaction still open'))
        } finally {
            warned.mockRestore()
        }
        // Whichever connections the other copy takes, none is in that transaction, and none commits it.
        const scopes = await Promise.all(Array.from({ length: 5 }, () => scopeOf(pages)))
        for (const { role, tenant } of scopes) expect([role, tenant]).toEqual([server.superuser.user, null])
        // Polled: the pool sends the close and does not wait for the server to act on it.
        await vi.waitFor(async () => {
            const { rows } = await sql`
                SELECT pid FROM pg_stat_activity
                WHERE application_name = ${name} AND state LIKE 'idle in transaction%'
            `.execute(admin)
            expect(rows).toEqual([])
        })
        expect((await docketsIn(pages, TENANTS.harbor)).labels).toEqual(['harbor'])
        await Promise.all([routes.getDb().destroy(), pages.getDb().destroy()])
    })
})
