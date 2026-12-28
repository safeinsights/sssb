import { randomUUID } from 'node:crypto'
import { sql, type Kysely, type Transaction } from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { DB } from '../../db/schema'
import type { DbPort } from '../../ports/db'
import { EMULATED_ARNS } from './contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'
import { createRealDataApiDb } from './db-data-api'
import { RdsDataEmulator } from './rds-data-emulator'

/**
 * A query still waiting its turn when a `withTenant` fails is never sent (safeinsights/sssb#1311). The turn is Kysely's to
 * keep: 0.29.10 rolls back behind the transaction's own queries and refuses those left waiting, where 0.29.9 rolled back
 * at once and let the waiting one follow, outside the transaction, with neither its role nor its tenant. So the kit's peer range
 * starts at 0.29.10, and this fails on a Kysely that goes back to that.
 *
 * The failure is one no query made. A query's own error ends the transaction in the database first. A COMMIT that fails is
 * not covered: 0.29.10 has a window of one microtask there (safeinsights/sssb#1322).
 */

const DATABASE = 'sssb_late_query'

let server: ContractServer
let emulator: RdsDataEmulator
/** A superuser's own connection, which sees every row. */
let admin: Kysely<DB>
const harbor = { id: randomUUID(), org: randomUUID() }
const ports = {} as Record<'pg' | 'the Data API', DbPort>

beforeAll(async () => {
    server = await startContractServer('late-query')
    await server.recreateDatabase(DATABASE)
    admin = server.connectAsSuperuser(DATABASE)
    // Each port logs in as a superuser too, past row-level security, so a write sent outside the transaction would land.
    ports.pg = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await ports.pg.migrateToLatest()
    emulator = new RdsDataEmulator(server.urlFor(DATABASE))
    ports['the Data API'] = createRealDataApiDb({ ...EMULATED_ARNS, database: DATABASE, client: emulator })
    await admin.insertInto('tenants').values({ id: harbor.id, slug: 'harbor', name: 'harbor' }).execute()
    await admin
        .insertInto('organizations')
        .values({ id: harbor.org, tenant_id: harbor.id, slug: 'depot', name: 'Depot' })
        .execute()
})
afterAll(async () => {
    for (const port of Object.values(ports)) await port.getDb().destroy()
    await emulator?.close()
    await server?.stop()
})

/** Written into the statement's text, so that a call that carried it can be told by its label. */
const write = (trx: Transaction<DB>, label: string) =>
    sql`
        INSERT INTO dockets (tenant_id, org_id, label, body, created_by_user_id)
        VALUES (${sql.lit(harbor.id)}, ${sql.lit(harbor.org)}, ${sql.lit(label)}, '', 'user_fixture')
    `.execute(trx)

const labelsLike = async (prefix: string) =>
    (await admin.selectFrom('dockets').select('label').where('label', 'like', `${prefix}%`).execute()).map(
        (docket) => docket.label,
    )

describe.each(['pg', 'the Data API'] as const)('work that fails with a query still waiting, on %s', (engine) => {
    test.each([
        ['at once', 0],
        ['while its first query runs', 40],
    ])('failing %s, never sends the waiting one', async (_when, delay) => {
        const label = `late-${randomUUID()}`
        const failure = new Error('the work failed')
        let late: Promise<unknown> | undefined
        const work = ports[engine].withTenant(harbor.id, (trx) =>
            Promise.all([
                sql`SELECT pg_sleep(0.15)::text`.execute(trx),
                delay === 0
                    ? Promise.reject(failure)
                    : new Promise((_, reject) => setTimeout(() => reject(failure), delay)),
                (late = write(trx, label)),
            ]),
        )
        await expect(work).rejects.toBe(failure)
        await expect(late).rejects.toThrow('Transaction is already rolled back')
        expect(await labelsLike(label)).toEqual([])
        expect(emulator.calls.filter((call) => call.sql?.includes(label))).toEqual([])
    })

    test('the same write lands in work that does not fail, so its absence above says something', async () => {
        const label = `kept-${randomUUID()}`
        await ports[engine].withTenant(harbor.id, (trx) => write(trx, label))
        expect(await labelsLike(label)).toEqual([label])
        if (engine === 'the Data API') {
            expect(emulator.calls.filter((call) => call.sql?.includes(label))).toHaveLength(1)
        }
    })
})
