import { Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import type { DbPort } from '../ports/db'
import { family } from './family'
import { migrateRegistryToLatest } from './migrate'
import { migrations } from './migrations'
import {
    erasePersonFromTable,
    erasePersonRows,
    newErasureToken,
    OPEN_PERSONAL_DATA_REQUEST_STATES,
    PERSONAL_DATA_REQUEST_STATES,
} from './personal-data'
import type { DB } from './schema'

// The helpers' behaviour on both engines is proved in ./personal-data-proofs.ts (the RLS proof suite). These pin what
// a proof run does not: the TypeScript lists against the table's CHECK and index, and the helpers' own refusals.
let db: Kysely<DB>
let port: DbPort
let tenantId: string

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    const [tenant] = await db.insertInto('tenants').values({ slug: 'harbor', name: 'Harbor' }).returning('id').execute()
    tenantId = tenant!.id
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenant, fn) => family.runWithTenant(db, tenant, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
})

afterAll(async () => {
    await db.destroy()
})

const definition = async (name: string) =>
    (
        await sql<{ def: string }>`
            SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ${name}
            UNION ALL SELECT pg_get_indexdef(indexrelid) FROM pg_index WHERE indexrelid::regclass::text = ${name}`.execute(
            db,
        )
    ).rows[0]?.def ?? ''

const quoted = (definitionText: string) => [...definitionText.matchAll(/'([a-z]+)'/g)].map((match) => match[1])

describe('personal-data requests', () => {
    it('lists exactly the states the CHECK allows, and exactly the open ones the index holds', async () => {
        expect(quoted(await definition('personal_data_requests_state_check')).sort()).toEqual(
            [...PERSONAL_DATA_REQUEST_STATES].sort(),
        )
        expect(quoted(await definition('personal_data_requests_open_idx')).sort()).toEqual(
            [...OPEN_PERSONAL_DATA_REQUEST_STATES].sort(),
        )
    })

    it('mints replacements an eraser accepts, never the same one twice', () => {
        const first = newErasureToken()
        expect(first).toMatch(/^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
        expect(newErasureToken()).not.toBe(first)
    })

    it('reports zero counts for a person with no rows, and passes the database refusal through', async () => {
        const input = {
            userId: 'fixture-nobody',
            emails: [],
            pseudonym: newErasureToken(),
            unlinked: newErasureToken(),
        }
        const counts = await erasePersonRows(port, tenantId, input)
        expect(Object.values(counts)).toEqual(Array(9).fill(0))
        await expect(erasePersonRows(port, tenantId, { ...input, unlinked: input.pseudonym })).rejects.toThrow(
            /must differ/,
        )
    })

    it("runs an app table's generated eraser by its table", async () => {
        const [org] = await db
            .insertInto('organizations')
            .values({ tenant_id: tenantId, slug: 'depot', name: 'Depot' })
            .returning('id')
            .execute()
        await db
            .insertInto('docket_watches')
            .values({
                tenant_id: tenantId,
                org_id: org!.id,
                watcher_id: 'fixture-steward',
                watcher_email: 'w@depot.test',
            })
            .execute()
        const input = {
            userId: 'fixture-steward',
            emails: [],
            pseudonym: newErasureToken(),
            unlinked: newErasureToken(),
        }
        expect(await erasePersonFromTable(port, tenantId, 'docket_watches', input)).toBe(1)
        expect(await erasePersonFromTable(port, tenantId, 'docket_watches', input)).toBe(0)
        await expect(erasePersonFromTable(port, tenantId, 'Docket Watches', input)).rejects.toThrow(
            /not a person eraser's name/,
        )
    })
})
