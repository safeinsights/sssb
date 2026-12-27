import { randomUUID } from 'node:crypto'
import { ExecuteStatementCommand } from '@aws-sdk/client-rds-data'
import { Kysely, sql } from 'kysely'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RdsDataCommand } from './rds-data-dialect'

/**
 * What the Data API driver learns of a database is the PROCESS's, not a module's (safeinsights/sssb#1252): a server build may hold
 * the module twice, one copy for pages and one for route handlers, and each would ask for every type again.
 */

/** A database whose describe function is `has` or not there, and a driver on it from a copy of the module of its own. */
async function driver(
    on: { secretArn: string; database: string; resourceArn?: string },
    has = true,
    before: (text: string) => Promise<unknown> | undefined = () => undefined,
) {
    vi.resetModules()
    const { RdsDataDialect } = await import('./rds-data-dialect')
    const sent: string[] = []
    const send = async (command: RdsDataCommand) => {
        const text =
            command instanceof ExecuteStatementCommand
                ? command.input.sql!
                : command.constructor.name.replace('TransactionCommand', '').toLowerCase()
        sent.push(text)
        await before(text)
        if (text === 'begin') return { transactionId: 'tx' }
        if (text === 'commit') return { transactionStatus: 'Transaction Committed' }
        if (text.includes('has_function_privilege')) return { records: [[{ booleanValue: has }]] }
        if (text.includes('public.sssb_describe(CAST') && !has) {
            throw Object.assign(new Error('ERROR: function public.sssb_describe(text) does not exist'), {
                name: 'DatabaseErrorException',
            })
        }
        return { records: text.includes('sssb_describe') ? [[{ arrayValue: { stringValues: ['uuid'] } }]] : [] }
    }
    const db = new Kysely<Record<string, never>>({
        dialect: new RdsDataDialect({ client: { send }, resourceArn: 'cluster', ...on }),
    })
    return { db, dialect: RdsDataDialect, asked: () => sent.filter((text) => text.includes('sssb_describe')).length }
}
const read = (db: Kysely<Record<string, never>>) => sql`select 1 from t where id = ${'a'}`.execute(db)

afterEach(() => void vi.useRealTimers())

describe('what the driver learns of a database', () => {
    it('is shared by two copies of the module, and by the calls they make at once', async () => {
        const on = { secretArn: randomUUID(), database: 'app' }
        const [pages, routes] = [await driver(on), await driver(on)]
        expect(pages.dialect).not.toBe(routes.dialect)
        await Promise.all([read(pages.db), read(routes.db)])
        await read(routes.db)
        expect(pages.asked() + routes.asked()).toBe(1)
    })

    it('is another database’s, cluster’s or secret’s never', async () => {
        const secretArn = randomUUID()
        const first = await driver({ secretArn, database: 'app' })
        await read(first.db)
        for (const on of [
            { secretArn, database: 'other' },
            { secretArn: randomUUID(), database: 'app' },
            { secretArn, database: 'app', resourceArn: 'another cluster' },
        ]) {
            const other = await driver(on)
            await read(other.db)
            expect(other.asked()).toBe(1)
        }
    })

    it('includes that the function is not there, for five minutes', async () => {
        vi.useFakeTimers()
        const { db, asked } = await driver({ secretArn: randomUUID(), database: 'app' }, false)
        const another = (n: number) => sql`select ${sql.lit(n)} from t where id = ${'a'}`.execute(db)
        // One call that finds nothing, then PREPARE, the read and DEALLOCATE.
        await another(1)
        expect(asked()).toBe(4)
        await another(2)
        expect(asked()).toBe(7)
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        await another(3)
        expect(asked()).toBe(11)
    })

    it('does not keep a caller waiting on a call that never answers', async () => {
        vi.useFakeTimers()
        const on = { secretArn: randomUUID(), database: 'app' }
        let frozen = true
        const { db, asked } = await driver(
            on,
            true,
            () => new Promise((resolve) => void (frozen || setTimeout(resolve, 10))),
        )
        void read(db)
        await vi.advanceTimersByTimeAsync(0)
        frozen = false
        const joined = [read(db), read(db)]
        await vi.advanceTimersByTimeAsync(4999)
        expect(asked()).toBe(1)
        await vi.advanceTimersByTimeAsync(1)
        await vi.advanceTimersByTimeAsync(100)
        await Promise.all(joined)
        const again = read(db)
        await vi.advanceTimersByTimeAsync(100)
        await again
        // Those who gave up together asked once between them.
        expect(asked()).toBe(2)
    })

    /** A read held in flight across a schema change, whose commit answers or is lost. */
    const acrossAChange = async (commits: boolean) => {
        let letGo = () => {}
        let first = true
        const { db, asked } = await driver({ secretArn: randomUUID(), database: 'app' }, true, (text) => {
            if (text === 'commit' && !commits) throw new Error('the connection was dropped')
            if (!first || !text.includes('public.sssb_describe(CAST')) return undefined
            first = false
            return new Promise<void>((resolve) => (letGo = resolve))
        })
        const before = read(db)
        await vi.waitFor(() => expect(asked()).toBe(1))
        await db
            .transaction()
            .execute((trx) => sql`alter table t alter column id type text`.execute(trx))
            .catch(() => undefined)
        return { db, asked, before, letGo: () => letGo() }
    }

    it.each([true, false])('starts over at a schema change (its commit answered: %s)', async (commits) => {
        // An answer asked for before the change goes to whoever asked, and no further.
        const { db, asked, before, letGo } = await acrossAChange(commits)
        letGo()
        await before
        await read(db)
        expect(asked()).toBe(2)
        await sql`alter table t alter column id type uuid`.execute(db)
        await read(db)
        expect(asked()).toBe(3)
    })

    it('lets nobody join, after a schema change, a call made before it', async () => {
        const { db, asked, before, letGo } = await acrossAChange(true)
        const started = Date.now()
        await read(db)
        expect(asked()).toBe(2)
        expect(Date.now() - started).toBeLessThan(2000)
        letGo()
        await before
    })

    it('stays, when a transaction only took back a savepoint, locked a table or set its search_path', async () => {
        const { db, asked } = await driver({ secretArn: randomUUID(), database: 'app' })
        await read(db)
        await db.transaction().execute(async (trx) => {
            await sql`savepoint a`.execute(trx)
            await sql`rollback to savepoint a`.execute(trx)
            await sql`lock table t`.execute(trx)
            await sql`set local search_path = a`.execute(trx)
        })
        await read(db)
        expect(asked()).toBe(1)
    })
})
