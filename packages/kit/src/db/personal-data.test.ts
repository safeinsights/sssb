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
    FRAMEWORK_ERASURE_COUNTS,
    listOpenPersonalDataRequests,
    listPersonalDataRequestsOfPerson,
    newErasureToken,
    OPEN_PERSONAL_DATA_REQUEST_STATES,
    openPersonalDataRequest,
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

/** The running erase request an eraser needs before it will run. */
const running = (input: { userId: string; emails: string[]; pseudonym: string; unlinked: string }) =>
    db
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenantId,
            kind: 'erase',
            state: 'running',
            subject_user_id: input.userId,
            subject_emails: input.emails,
            pseudonym: input.pseudonym,
            unlinked: input.unlinked,
            requested_by: 'fixture-operator',
        })
        .execute()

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
        await expect(erasePersonRows(port, tenantId, input)).rejects.toThrow(/no running erase request/)
        await running(input)
        const counts = await erasePersonRows(port, tenantId, input)
        expect(Object.values(counts)).toEqual(Array(FRAMEWORK_ERASURE_COUNTS.length).fill(0))
        await expect(erasePersonRows(port, tenantId, { ...input, unlinked: input.pseudonym })).rejects.toThrow(
            /must differ/,
        )
    })

    it('converges on the winner when another request opens between its read and its insert', async () => {
        // A port that lets the competing request in right after the helper's first read finds nothing.
        let raced = false
        const racing: DbPort = {
            ...port,
            withTenant: async (tenant, fn) => {
                const result = await port.withTenant(tenant, fn)
                if (!raced) {
                    raced = true
                    await db
                        .insertInto('personal_data_requests')
                        .values({
                            tenant_id: tenantId,
                            kind: 'export',
                            subject_user_id: 'fixture-racer',
                            requested_by: 'winner',
                        })
                        .execute()
                }
                return result
            },
        }
        const { request, created } = await openPersonalDataRequest(racing, tenantId, {
            kind: 'export',
            subjectUserId: 'fixture-racer',
            subjectEmails: [],
            requestedBy: 'loser',
        })
        expect(raced).toBe(true)
        expect(created).toBe(false)
        expect(request.requestedBy).toBe('winner')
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
        await running(input)
        expect(await erasePersonFromTable(port, tenantId, 'docket_watches', input)).toBe(1)
        expect(await erasePersonFromTable(port, tenantId, 'docket_watches', input)).toBe(0)
        await expect(erasePersonFromTable(port, tenantId, 'Docket Watches', input)).rejects.toThrow(
            /not a person eraser's name/,
        )
    })

    it("lists a person's own requests newest first and the tenant's open ones oldest first, each in its tenant alone", async () => {
        const [other] = await db
            .insertInto('tenants')
            .values({ slug: 'lakeside', name: 'Lakeside' })
            .returning('id')
            .execute()
        const row = (tenant: string, over: Record<string, unknown>) => ({
            tenant_id: tenant,
            requested_by: 'fixture-lister',
            ...over,
        })
        const at = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString()
        await db
            .insertInto('personal_data_requests')
            .values([
                row(tenantId, { kind: 'export', state: 'done', subject_user_id: 'fixture-lister', created_at: at(1) }),
                row(tenantId, { kind: 'erase', state: 'held', subject_user_id: 'fixture-lister', created_at: at(2) }),
                row(tenantId, {
                    kind: 'export',
                    state: 'blocked',
                    subject_user_id: 'fixture-other',
                    created_at: at(3),
                }),
                row(tenantId, {
                    kind: 'erase',
                    state: 'cancelled',
                    subject_user_id: 'fixture-third',
                    created_at: at(4),
                }),
                // The same person's id in another tenant: never listed here.
                row(other!.id, { kind: 'erase', state: 'held', subject_user_id: 'fixture-lister', created_at: at(5) }),
            ] as never)
            .execute()

        const own = await listPersonalDataRequestsOfPerson(port, tenantId, 'fixture-lister')
        expect(own.map((r) => [r.kind, r.state])).toEqual([
            ['erase', 'held'],
            ['export', 'done'],
        ])
        expect(await listPersonalDataRequestsOfPerson(port, tenantId, 'fixture-never-asked')).toEqual([])

        const open = await listOpenPersonalDataRequests(port, tenantId)
        const mine = open.filter((r) =>
            ['fixture-lister', 'fixture-other', 'fixture-third'].includes(r.subjectUserId ?? ''),
        )
        // Open ones only (a done copy and a cancelled erasure are not), oldest first, this tenant's alone.
        expect(mine.map((r) => [r.subjectUserId, r.state])).toEqual([
            ['fixture-lister', 'held'],
            ['fixture-other', 'blocked'],
        ])
        expect(await listOpenPersonalDataRequests(port, tenantId, 1)).toHaveLength(1)
    })
})
