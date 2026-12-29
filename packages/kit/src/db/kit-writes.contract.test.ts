import { Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { EMULATED_ARNS } from '../adapters/real/contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from '../adapters/real/contract-postgres'
import { createRealDb } from '../adapters/real/db'
import { createRealDataApiDb } from '../adapters/real/db-data-api'
import { dbPortFor } from '../adapters/real/db-port'
import { RdsDataEmulator } from '../adapters/real/rds-data-emulator'
import type { DbPort } from '../ports/db'
import { recordJobStatus, submitJob } from './jobs'
import { migrateToLatest } from './migrate'
import type { DB } from './schema'

/**
 * WHAT THE KIT'S OWN WRITES STORE, on every engine: the simulated database's, `pg` and the RDS Data API driver (its
 * emulator). A value one engine converts and another keeps shows nowhere else, since a unit test runs on the first
 * alone.
 */

const ENGINES = ['pglite', 'pg', 'the Data API'] as const

interface World {
    db: DbPort
    /** The login, which bypasses row-level security here: it reads what is stored. */
    login: Kysely<DB>
    tenantId: string
    orgId: string
}

const worlds = {} as Record<(typeof ENGINES)[number], World>
const closing: (() => Promise<unknown>)[] = []
let server: ContractServer

async function seeded(db: DbPort, login: Kysely<DB>): Promise<World> {
    const { id: tenantId } = await login
        .insertInto('tenants')
        .values({ slug: 'harbor', name: 'Harbor' })
        .returning('id')
        .executeTakeFirstOrThrow()
    const { id: orgId } = await login
        .insertInto('organizations')
        .values({ tenant_id: tenantId, slug: 'depot', name: 'Depot' })
        .returning('id')
        .executeTakeFirstOrThrow()
    return { db, login, tenantId, orgId }
}

beforeAll(async () => {
    server = await startContractServer('sssb-kit-writes')
    closing.push(() => server.stop())
    const migrated = async (database: string) => {
        await server.recreateDatabase(database)
        const port = createRealDb(server.urlFor(database), CONTRACT_SSL)
        closing.push(() => port.getDb().destroy())
        await port.migrateToLatest()
        return port
    }
    const pg = await migrated('sssb_kit_writes')
    worlds.pg = await seeded(pg, pg.getDb())

    const database = 'sssb_kit_writes_data_api'
    const owner = await migrated(database)
    const emulator = new RdsDataEmulator(server.urlFor(database))
    closing.push(() => emulator.close())
    worlds['the Data API'] = await seeded(
        createRealDataApiDb({ ...EMULATED_ARNS, database, client: emulator }),
        owner.getDb(),
    )

    const inProcess = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    closing.push(() => inProcess.destroy())
    await migrateToLatest(inProcess)
    worlds.pglite = await seeded(dbPortFor(inProcess), inProcess)
}, 180_000)

afterAll(async () => {
    for (const close of closing.reverse()) await close()
})

const runner = { start: async () => undefined }

describe.each(ENGINES)('a job’s payload on %s (safeinsights/sssb#1382)', (engine) => {
    /** The payload each of `kind`'s jobs holds, as Postgres writes it, the first attempt first. */
    const storedFor = async (jobId: string) => {
        const { rows } = await sql<{ payload: string }>`
            SELECT payload::text AS payload FROM jobs WHERE ${jobId}::uuid IN (id, retry_of) ORDER BY attempt
        `.execute(worlds[engine].login)
        return rows.map((row) => row.payload)
    }

    test.each<[string, unknown, string]>([
        ['an object', { note: '{"b": 1}', none: null, list: [] }, '{"list": [], "none": null, "note": "{\\"b\\": 1}"}'],
        ['an empty array', [], '[]'],
        ['an array of text', ['a', '{b}'], '["a", "{b}"]'],
        ['an array of objects', [{ a: 1 }], '[{"a": 1}]'],
        ['a string that is JSON text of an object', '{"b": 1}', '{"b": 1}'],
        ['a string that is JSON text of a string', '"text"', '"text"'],
        ['a string that is JSON text of null', 'null', 'null'],
        ['a number', 5, '5'],
        ['nothing', undefined, '{}'],
    ])('%s is stored as it is, and so is its retry’s', async (_what, payload, stored) => {
        const { db, tenantId, orgId } = worlds[engine]
        const { id } = await submitJob(db, runner, { tenantId, orgId, kind: 'flaky-dockets', payload })
        expect(await storedFor(id)).toEqual([stored])
        await recordJobStatus(db, tenantId, id, 'running')
        expect((await recordJobStatus(db, tenantId, id, 'failed')).retry).not.toBeNull()
        expect(await storedFor(id)).toEqual([stored, stored])
    })
})
