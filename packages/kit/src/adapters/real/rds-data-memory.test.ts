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
async function driver(on: { secretArn: string; database: string }, has = true) {
    vi.resetModules()
    const { RdsDataDialect } = await import('./rds-data-dialect')
    const sent: string[] = []
    const send = async (command: RdsDataCommand) => {
        if (!(command instanceof ExecuteStatementCommand)) return { transactionId: 'tx' }
        const text = command.input.sql!
        sent.push(text)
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
})
