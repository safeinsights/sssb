import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { EMULATED_ARNS } from '../adapters/real/contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from '../adapters/real/contract-postgres'
import { createRealDb } from '../adapters/real/db'
import { createRealDataApiDb } from '../adapters/real/db-data-api'
import type { RdsDataCommand } from '../adapters/real/rds-data-dialect'
import { RdsDataEmulator } from '../adapters/real/rds-data-emulator'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'
import type { DB } from './schema'
import { createEndpoint, enqueueWebhookEventIn, enqueueWebhookEventsIn, listDeliveriesForOrg } from './webhooks'

/*
 * OUTBOUND WEBHOOKS ON REAL POSTGRES (safeinsights/sssb#1115, #1116), through the `pg` driver and through the RDS Data
 * API driver (its emulator), each over a database of its own, migrated and seeded alike: two teams of one tenant
 * (`depot`, `annex` in `harbor`) and a team of another (`wharf` in `lakeside`), each with an endpoint subscribed to
 * `docket.filed`.
 *
 * - An event queued with `enqueueWebhookEventIn` is the transaction's: it commits with the change beside it, in the
 *   transaction's tenant, and a change that fails takes it back with it. The simulated database has one connection and
 *   cannot show a transaction's isolation; this is where it is proved.
 * - `enqueueWebhookEventsIn` queues each event for its own team's endpoints, and splits a batch no one statement can
 *   hold on the Data API, by its rows and by its bytes; a change that fails after a batch's inserts takes all of them
 *   back. What it costs in calls is ../adapters/real/data-api-budget.contract.test.ts's.
 * - `listDeliveriesForOrg` is one team's deliveries, newest first, and its keyset cursor walks a page boundary inside a
 *   batch written in one transaction (one `created_at` to the microsecond) without losing or repeating a row.
 */

const DATABASES = { pg: 'sssb_webhooks_pg', dataApi: 'sssb_webhooks_data_api' } as const
const NOW = new Date('2026-12-20T12:00:00.000Z')

interface World {
    harbor: string
    lakeside: string
    depot: string
    annex: string
    wharf: string
}

let server: ContractServer
let emulator: RdsDataEmulator | null = null
const ports: DbPort[] = []

async function seed(db: Kysely<DB>): Promise<World> {
    const tenant = async (slug: string) =>
        (await db.insertInto('tenants').values({ slug, name: slug }).returning('id').executeTakeFirstOrThrow()).id
    const org = async (tenantId: string, slug: string) =>
        (
            await db
                .insertInto('organizations')
                .values({ tenant_id: tenantId, slug, name: slug })
                .returning('id')
                .executeTakeFirstOrThrow()
        ).id
    const harbor = await tenant('harbor')
    const lakeside = await tenant('lakeside')
    return {
        harbor,
        lakeside,
        depot: await org(harbor, 'depot'),
        annex: await org(harbor, 'annex'),
        wharf: await org(lakeside, 'wharf'),
    }
}

/** A database migrated and seeded through the pg driver, then the port the pass reads it through. */
async function prepare(database: string): Promise<{ db: DbPort; world: World }> {
    await server.recreateDatabase(database)
    const owner = createRealDb(server.urlFor(database), CONTRACT_SSL)
    ports.push(owner)
    await owner.migrateToLatest()
    const world = await seed(owner.getDb())
    return { db: owner, world }
}

async function endpointsFor(db: DbPort, world: World): Promise<Record<'depot' | 'annex' | 'wharf', string>> {
    const make = async (tenantId: string, orgId: string, host: string) =>
        (
            await createEndpoint(db, {
                tenantId,
                orgId,
                url: `https://${host}.example.test/in`,
                eventKinds: ['docket.filed'],
                secret: `whsec_${host}`,
                createdBy: 'fixture-lead',
            })
        ).id
    return {
        depot: await make(world.harbor, world.depot, 'depot'),
        annex: await make(world.harbor, world.annex, 'annex'),
        wharf: await make(world.lakeside, world.wharf, 'wharf'),
    }
}

const filed = (orgId: string, label: string) => ({
    orgId,
    kind: 'docket.filed' as const,
    payload: { docketId: label, label, orgId },
})

const sqlOf = (command: RdsDataCommand): string => ('sql' in command.input ? (command.input.sql ?? '') : '')

/** Every delivery row, read past RLS, as the server's superuser. */
async function allDeliveries(database: string) {
    const superuser = server.connectAsSuperuser(database)
    try {
        return await superuser
            .selectFrom('webhook_deliveries')
            .select(['tenant_id', 'endpoint_id', 'payload', 'status'])
            .execute()
    } finally {
        await superuser.destroy()
    }
}

/** The pass, over `db` (the port under test) on `database`, migrated and seeded as `world`. */
async function provePass(db: DbPort, database: string, world: World): Promise<void> {
    const endpoint = await endpointsFor(db, world)

    // Committed: the change and its event, together, in the transaction's tenant. Only depot's endpoint is subscribed
    // in depot, so annex's and wharf's get nothing.
    const queued = await db.withTenant(world.harbor, async (trx) => {
        await recordAuditEventIn(db, trx, {
            orgId: world.depot,
            actorUserId: 'fixture-lead',
            action: 'docket.filed' as never,
            subjectType: 'Docket' as never,
            subjectId: 'committed',
        })
        return enqueueWebhookEventIn(db, trx, filed(world.depot, 'committed'), NOW)
    })
    expect(queued).toBe(1)
    let rows = await allDeliveries(database)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ tenant_id: world.harbor, endpoint_id: endpoint.depot, status: 'pending' })

    // A change that fails takes its event back with it: neither its audit row nor its delivery is left.
    await expect(
        db.withTenant(world.harbor, async (trx) => {
            await recordAuditEventIn(db, trx, {
                orgId: world.depot,
                actorUserId: 'fixture-lead',
                action: 'docket.filed' as never,
                subjectType: 'Docket' as never,
                subjectId: 'rolled-back',
            })
            await enqueueWebhookEventIn(db, trx, filed(world.depot, 'rolled-back'), NOW)
            throw new Error('the change failed')
        }),
    ).rejects.toThrow('the change failed')
    rows = await allDeliveries(database)
    expect(rows.map((row) => (row.payload as { label: string }).label)).toEqual(['committed'])
    const superuser = server.connectAsSuperuser(database)
    try {
        const audit = await superuser
            .selectFrom('audit_events')
            .select('subject_id')
            .where('subject_id', 'in', ['committed', 'rolled-back'])
            .execute()
        expect(audit.map((row) => row.subject_id)).toEqual(['committed'])
    } finally {
        await superuser.destroy()
    }

    // A tenant's transaction reaches no other tenant's endpoint: wharf's id named from harbor queues nothing.
    expect(
        await db.withTenant(world.harbor, (trx) => enqueueWebhookEventIn(db, trx, filed(world.wharf, 'x'), NOW)),
    ).toBe(0)

    // One batch in one transaction (one created_at), then the team's list: depot's rows only, walked two at a time.
    await db.withTenant(world.harbor, async (trx) => {
        for (const label of ['b1', 'b2', 'b3']) await enqueueWebhookEventIn(db, trx, filed(world.depot, label), NOW)
        await enqueueWebhookEventIn(db, trx, filed(world.annex, 'annex-only'), NOW)
    })
    await db.withTenant(world.lakeside, (trx) => enqueueWebhookEventIn(db, trx, filed(world.wharf, 'wharf-only'), NOW))
    const seen: string[] = []
    let after = null
    for (let page = 0; page < 5; page++) {
        const result = await listDeliveriesForOrg(db, { tenantId: world.harbor, orgId: world.depot, after, limit: 2 })
        expect(result.rows.length).toBeLessThanOrEqual(2)
        for (const row of result.rows) {
            expect(row.endpointId).toBe(endpoint.depot)
            expect(row.endpointUrl).toBe('https://depot.example.test/in')
            seen.push(row.id)
        }
        if (!result.nextCursor) break
        const { parseDbKeysetCursor } = await import('./keyset')
        const parsed = parseDbKeysetCursor(result.nextCursor)
        if (parsed.kind !== 'after') throw new Error(`a cursor the pager minted did not parse: ${result.nextCursor}`)
        after = parsed.position
    }
    // committed + b1..b3, each once.
    expect(seen).toHaveLength(4)
    expect(new Set(seen).size).toBe(4)
    // Another team's page holds its own alone, and a team named from another tenant holds nothing.
    const annexPage = await listDeliveriesForOrg(db, {
        tenantId: world.harbor,
        orgId: world.annex,
        after: null,
        limit: 50,
    })
    expect(annexPage.rows.map((row) => row.endpointId)).toEqual([endpoint.annex])
    const crossed = await listDeliveriesForOrg(db, {
        tenantId: world.harbor,
        orgId: world.wharf,
        after: null,
        limit: 50,
    })
    expect(crossed.rows).toEqual([])

    // Many events in one call, two teams' among them and one that names another tenant's team, which reaches nothing.
    // depot has 304 of them, more than one insert holds.
    const many = Array.from({ length: 300 }, (_, i) => filed(world.depot, `many-${i}`))
    const mixed = [...many, filed(world.annex, 'many-annex'), filed(world.wharf, 'many-crossed')]
    // However Postgres lets a team's uuid be spelled, its event is that team's: none is dropped for its spelling.
    const spellings = {
        'many-capitals': world.depot.toUpperCase(),
        'many-braces': `{${world.depot}}`,
        'many-bare': world.depot.replaceAll('-', ''),
        'many-fours': world.depot.replaceAll('-', '').replace(/(.{4})(?=.)/g, '$1-'),
    }
    for (const [label, orgId] of Object.entries(spellings)) mixed.push(filed(orgId, label))
    expect(await db.withTenant(world.harbor, (trx) => enqueueWebhookEventsIn(db, trx, mixed, NOW))).toBe(305)
    const queuedMany = (await allDeliveries(database)).filter((row) => labelOf(row).startsWith('many-'))
    const byEndpoint = (id: string) =>
        queuedMany
            .filter((row) => row.endpoint_id === id)
            .map(labelOf)
            .sort()
    expect(byEndpoint(endpoint.depot)).toEqual([...many.map((e) => e.payload.label), ...Object.keys(spellings)].sort())
    expect(byEndpoint(endpoint.annex)).toEqual(['many-annex'])
    expect(byEndpoint(endpoint.wharf)).toEqual([])
    expect(new Set(queuedMany.map((row) => row.tenant_id))).toEqual(new Set([world.harbor]))

    // All of a batch's inserts are the transaction's: what fails after them takes every one back.
    await expect(
        db.withTenant(world.harbor, async (trx) => {
            expect(await enqueueWebhookEventsIn(db, trx, mixed, NOW)).toBe(305)
            throw new Error('the change failed')
        }),
    ).rejects.toThrow('the change failed')
    expect((await allDeliveries(database)).filter((row) => labelOf(row).startsWith('many-'))).toHaveLength(305)
}

const labelOf = (row: { payload: unknown }): string => (row.payload as { label: string }).label

beforeAll(async () => {
    server = await startContractServer('sssb-webhooks')
}, 120_000)

afterAll(async () => {
    for (const port of ports) await port.getDb().destroy()
    await emulator?.close()
    await server?.stop()
})

describe('outbound webhooks (contract, real Postgres)', () => {
    test('through the pg driver', async () => {
        const { db, world } = await prepare(DATABASES.pg)
        await provePass(db, DATABASES.pg, world)
    }, 240_000)

    test('through the RDS Data API driver (its emulator)', async () => {
        const { world } = await prepare(DATABASES.dataApi)
        emulator = new RdsDataEmulator(server.urlFor(DATABASES.dataApi))
        const sent: RdsDataCommand[] = []
        const over = emulator
        const db = createRealDataApiDb({
            resourceArn: EMULATED_ARNS.resourceArn,
            secretArn: EMULATED_ARNS.secretArn,
            database: DATABASES.dataApi,
            client: {
                send: (command: RdsDataCommand) => {
                    sent.push(command)
                    return over.send(command)
                },
            },
        })
        ports.push(db)
        await provePass(db, DATABASES.dataApi, world)

        // What each insert of a batch asks of the Data API: under its 65,536 characters of SQL, which the emulator
        // refuses, and its 4 MiB a request, which the emulator does not know. A payload of quotes is the worst case:
        // each is escaped twice on the wire.
        const inserts = () => sent.filter((c) => /^\s*insert into "webhook_deliveries"/i.test(sqlOf(c)))
        const queue = async (events: ReturnType<typeof filed>[]) => {
            sent.length = 0
            await db.withTenant(world.harbor, (trx) => enqueueWebhookEventsIn(db, trx, events, NOW))
            return inserts().map((c) => ({
                sql: sqlOf(c).length,
                request: Buffer.byteLength(JSON.stringify(c.input)),
            }))
        }
        const full = await queue(Array.from({ length: 251 }, (_, i) => filed(world.depot, `lot-${i}`)))
        expect(full, 'the 251st delivery takes a second insert').toHaveLength(2)
        for (const { sql } of full) expect(sql).toBeLessThan(65_536 * 0.8)
        const large = await queue(Array.from({ length: 5 }, () => filed(world.depot, '"'.repeat(150 * 1024))))
        expect(large, 'about 1.2 MB each on the wire (the label is in it twice), so two to an insert').toHaveLength(3)
        // Three bytes a character, so counted in characters all five would go in one request.
        const wide = await queue(Array.from({ length: 5 }, () => filed(world.depot, '記'.repeat(200 * 1024))))
        expect(wide, 'about 1.2 MB each on the wire').toHaveLength(3)
        for (const { request } of [...large, ...wide]) expect(request).toBeLessThan(4 * 1024 * 1024)

        // More teams than one statement can name: the endpoints are read in parts, and annex, in the last, is found.
        // depot is named at both ends, in two spellings, and still gets each of its two events once.
        const strangers = Array.from({ length: 2_700 }, () => filed(randomUUID(), 'stranger'))
        const ends = [filed(world.annex, 'last'), filed(world.depot, 'last')]
        const crowd = [filed(world.depot.toUpperCase(), 'first'), ...strangers, ...ends]
        expect(await db.withTenant(world.harbor, (trx) => enqueueWebhookEventsIn(db, trx, crowd, NOW))).toBe(3)
    }, 240_000)
})
