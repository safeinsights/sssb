import { CommittedTransactionError, Kysely, sql, type Transaction } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../db/schema'
import type { DbPort } from '../../ports/db'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { openPglite, PGliteDialect } from './pglite-dialect'

/**
 * A transaction whose work throws ANOTHER transaction's end comes back with its own still open: Kysely takes the error
 * for this one's, and sends no rollback. The simulated database has one connection, so the next query, whoever asked,
 * ran inside it, as `app_user` and in its tenant (safeinsights/sssb#1309). The real transports' twins are
 * ../real/server-pool.contract.test.ts and ../real/rds-data.contract.test.ts.
 */

const tmp = makeTestTmpDir('app-open-transaction-')
let db: DbPort
let tenantId: string

beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    db = (await import('./db')).fakeDb
    await db.ready()
    tenantId = (await db.getDb().selectFrom('tenants').select('id').executeTakeFirstOrThrow()).id
}, 60_000)
afterAll(async () => {
    const { closeFakeDb } = await import('./db')
    await closeFakeDb()
    delete process.env['APP_DATA_DIR']
})

const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
afterEach(() => warned.mockClear())

/** As whom, and in which tenant, a query runs. */
const scopeOf = async (handle: Kysely<DB>) =>
    (
        await sql<{ role: string; tenant: string | null }>`
            SELECT current_user AS role, NULLIF(current_setting('app.current_tenant', true), '') AS tenant`.execute(
            handle,
        )
    ).rows[0]

const rename = (trx: Kysely<DB>, name: string) => trx.updateTable('tenants').set({ name }).execute()

/** A `trx` whose transaction has ended. */
async function finishedTrx(): Promise<Transaction<DB>> {
    let finished!: Transaction<DB>
    await db.withTenant(tenantId, async (trx) => void (finished = trx))
    return finished
}

describe('a transaction that comes back open', () => {
    it('is rolled back before the next query, which runs outside it', async () => {
        const outside = await scopeOf(db.getDb())
        const finished = await finishedTrx()
        const outer = db
            .getDb()
            .transaction()
            .execute(async (trx) => {
                await rename(trx, 'never kept')
                await sql`SELECT set_config('app.current_tenant', ${tenantId}, true), set_config('role', 'app_user', true)`.execute(
                    trx,
                )
                await scopeOf(finished)
            })
        // Asked for while the transaction holds the connection, so it is the very next to take it.
        const next = scopeOf(db.getDb())

        await expect(outer).rejects.toBeInstanceOf(CommittedTransactionError)
        expect(await next).toEqual(outside)
        expect(outside?.tenant).toBeNull()
        const names = await db.getDb().selectFrom('tenants').select('name').execute()
        expect(names.map(({ name }) => name)).not.toContain('never kept')
        expect(warned.mock.calls).toEqual([
            [expect.stringMatching(/still open, so the transaction was rolled back: .*a trx used after/)],
        ])
    })

    it('is rolled back in its failed state, and with statements of its own still running', async () => {
        const outside = await scopeOf(db.getDb())
        const finished = await finishedTrx()
        const failed = db.withTenant(tenantId, async (trx) => {
            await sql`SELECT 1 / 0`.execute(trx).catch(() => undefined)
            await scopeOf(finished)
        })
        await expect(failed).rejects.toBeInstanceOf(CommittedTransactionError)
        expect(await scopeOf(db.getDb())).toEqual(outside)

        const lost: Promise<unknown>[] = []
        const busy = db.withTenant(tenantId, async (trx) => {
            lost.push(scopeOf(trx), scopeOf(trx))
            for (const query of lost) query.catch(() => undefined)
            await scopeOf(finished)
        })
        await expect(busy).rejects.toBeInstanceOf(CommittedTransactionError)
        await Promise.allSettled(lost)
        expect(await scopeOf(db.getDb())).toEqual(outside)
        expect(warned).toHaveBeenCalledTimes(2)
    })

    it("is left alone when it is another handle's over the same pglite", async () => {
        // As the simulated world's is: the handle its seeder is given and the one every caller gets.
        const client = openPglite()
        const [seeder, everyone] = [0, 1].map(() => new Kysely<DB>({ dialect: new PGliteDialect(client) }))
        await everyone!.transaction().execute(async (trx) => {
            await sql`SET LOCAL app.current_tenant = 'mine'`.execute(trx)
            await scopeOf(seeder!)
            expect((await scopeOf(trx))?.tenant).toBe('mine')
        })
        // And begun in the same instant as the other's query, before pglite has answered either.
        const begun = everyone!.transaction().execute(async (trx) => {
            await sql`SET LOCAL app.current_tenant = 'mine'`.execute(trx)
            await scopeOf(trx)
            return (await scopeOf(trx))?.tenant
        })
        await scopeOf(seeder!)
        expect(await begun).toBe('mine')
        expect(warned).not.toHaveBeenCalled()
        await client.close()
        // Closed, it has no transaction to end, and the query's own error is the one to see.
        await expect(scopeOf(everyone!)).rejects.toThrow('PGlite is closed')
        expect(warned).not.toHaveBeenCalled()
    })

    it('says nothing where Kysely ended it', async () => {
        await db.withTenant(tenantId, scopeOf)
        await expect(db.withTenant(tenantId, () => Promise.reject(new Error('mine')))).rejects.toThrow('mine')
        // A commit Postgres refuses, which ends the transaction too.
        await expect(
            db
                .getDb()
                .transaction()
                .execute(async (trx) => {
                    await sql`CREATE TEMP TABLE late (id int UNIQUE DEFERRABLE INITIALLY DEFERRED)`.execute(trx)
                    await sql`INSERT INTO late VALUES (1), (1)`.execute(trx)
                }),
        ).rejects.toThrow(/duplicate key/)
        expect(warned).not.toHaveBeenCalled()
    })
})
