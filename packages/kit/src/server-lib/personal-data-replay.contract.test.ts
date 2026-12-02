import { personalData } from '@sssb/app-config/personal-data'
import { type Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { EMULATED_ARNS } from '../adapters/real/contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from '../adapters/real/contract-postgres'
import { createRealDb } from '../adapters/real/db'
import { createRealDataApiDb } from '../adapters/real/db-data-api'
import { RdsDataEmulator } from '../adapters/real/rds-data-emulator'
import { getPersonalDataRequest } from '../db/personal-data'
import type { DB } from '../db/schema'
import type { Account } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { StoragePort } from '../ports/storage'
import { expectPersonErased } from '../testing/person-erased'
import { ERASURE_LOG_PREFIX, type ErasureLogDeps } from './erasure-log'
import { PERSONAL_DATA_SETTLE_MS, type PersonalDataDeps, requestErasure, runPersonalDataRequest } from './personal-data'
import { runErasureReplay } from './personal-data-replay'

// Nobody is notified here; the fan-out's deferred channels would reach the adapter registry.
vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

/*
 * THE REPLAY AFTER A BACKUP RESTORE, on real Postgres (safeinsights/sssb#101, ADR-0016 decision 7; the plan's second
 * level of proof), through both drivers. The original database is seeded and copied with `CREATE DATABASE … TEMPLATE`
 * twice (the backup, one copy per driver); the person is erased in the original, which writes the erasure log to a
 * store no copy holds; then each copy runs the tick's replay and the normal run with the same log, through the `pg`
 * driver and through the RDS Data API driver (its emulator), and holds nothing of the person afterwards.
 */

const ORIGINAL = 'sssb_replay_original'
const COPIES = { pg: 'sssb_replay_pg', dataApi: 'sssb_replay_data_api' } as const
const KEY = 'c'.repeat(48)
const PERSON = 'fixture-replayed'
const EMAIL = 'replayed@example.test'
const T0 = new Date('2026-12-01T12:00:00.000Z')
const OPERATOR = { userId: 'fixture-steward', credential: { kind: 'session' as const, id: null } }

let server: ContractServer
let emulator: RdsDataEmulator | null = null
const ports: DbPort[] = []
const objects = new Map<string, { body: Uint8Array; contentType: string }>()
const store = {
    async put(key: string, body: Uint8Array | string, contentType: string) {
        objects.set(key, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, contentType })
    },
    async get(key: string) {
        return objects.get(key) ?? null
    },
    async list(prefix: string) {
        return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort()
    },
    async delete(keys: readonly string[]) {
        for (const key of keys) objects.delete(key)
    },
} as unknown as StoragePort
const log: ErasureLogDeps = { storage: store, key: async () => KEY }

const accounts = new Map<string, Account>([[PERSON, { id: PERSON, name: 'Replayed', emails: [EMAIL] }]])
const auth = {
    async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
        if (tenantSlug !== 'harbor') return null
        if ('id' in lookup) return accounts.get(lookup.id) ?? null
        return [...accounts.values()].find((a) => a.emails.includes(lookup.email.toLowerCase())) ?? null
    },
    memberOrgs: async () => [],
    revokeInvites: async () => 0,
    removeFromOrgs: async () => 0,
    deleteAccount: async () => 'absent' as const,
    listMembers: async () => [],
}
const depsFor = (db: DbPort): PersonalDataDeps => ({
    db,
    auth,
    storage: store,
    inventory: personalData,
    notify: null,
    erasureLog: log,
})

let harbor = ''
let steward = ''
let requestId = ''
let pseudonym = ''

/** The person's rows in harbor: an app row, a notice, an acceptance, an audit row, an inbound mail. */
async function seed(db: Kysely<DB>): Promise<void> {
    harbor = (
        await db
            .insertInto('tenants')
            .values({ slug: 'harbor', name: 'Harbor' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    const depot = (
        await db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug: 'depot', name: 'depot' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    steward = (
        await db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug: 'steward', name: 'steward' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    const terms = (
        await db
            .insertInto('agreements')
            .values({ tenant_id: harbor, kind: 'tos', title: 'Terms', body_md: 'terms', gating: 'advisory' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    await db
        .insertInto('dockets')
        .values({ tenant_id: harbor, org_id: depot, label: 'l', body: 'b', created_by_user_id: PERSON })
        .execute()
    await db
        .insertInto('notifications')
        .values({ tenant_id: harbor, org_id: depot, recipient_user_id: PERSON, kind: 'org.invited', payload: {} })
        .execute()
    await db
        .insertInto('agreement_acceptances')
        .values({ tenant_id: harbor, agreement_id: terms, agreement_version: 1, user_id: PERSON })
        .execute()
    await db
        .insertInto('inbound_emails')
        .values({ tenant_id: harbor, org_id: depot, from_email: EMAIL, to_email: 'desk@example.test' })
        .execute()
}

beforeAll(async () => {
    server = await startContractServer('sssb-replay')
    await server.recreateDatabase(ORIGINAL)
    const original = createRealDb(server.urlFor(ORIGINAL), CONTRACT_SSL)
    await original.migrateToLatest()
    await seed(original.getDb())
    // The backup: a copy of the database as it is now, which needs every connection to it closed.
    await original.getDb().destroy()
    const admin = server.connectAsSuperuser(server.maintenanceDatabase)
    try {
        for (const copy of Object.values(COPIES)) {
            await sql`DROP DATABASE IF EXISTS ${sql.id(copy)} WITH (FORCE)`.execute(admin)
            await sql`CREATE DATABASE ${sql.id(copy)} TEMPLATE ${sql.id(ORIGINAL)}`.execute(admin)
        }
    } finally {
        await admin.destroy()
    }

    // The erasure, in the original only.
    const live = createRealDb(server.urlFor(ORIGINAL), CONTRACT_SSL)
    ports.push(live)
    const deps = depsFor(live)
    const { request } = await requestErasure(
        { ...deps, inventory: { ...personalData, policy: { ...personalData.policy, holdDays: 0 } } },
        { tenantId: harbor, orgId: steward, actor: OPERATOR, by: 'operator', subjectUserId: PERSON, now: T0 },
    )
    requestId = request.id
    pseudonym = request.pseudonym!
    expect((await runPersonalDataRequest(live, harbor, requestId, deps, T0)).outcome).toBe('settling')
    const settle = new Date(T0.getTime() + PERSONAL_DATA_SETTLE_MS)
    expect((await runPersonalDataRequest(live, harbor, requestId, deps, settle)).outcome).toBe('done')
    await expectPersonErased(server.connectAsSuperuser(ORIGINAL), harbor, { id: PERSON, emails: [EMAIL] })
    expect(await store.list(ERASURE_LOG_PREFIX)).toHaveLength(1)
    // The provider has deleted the account since: the replay must not need it.
    accounts.delete(PERSON)
}, 240_000)

afterAll(async () => {
    for (const port of ports) await port.getDb().destroy()
    await emulator?.close()
    await server?.stop()
})

/** The restored copy, through `port`: the replay, then the runs it made due, then the scan of the copy. */
async function replayOn(port: DbPort, database: string): Promise<void> {
    const superuser = server.connectAsSuperuser(database)
    await expect(expectPersonErased(superuser, harbor, { id: PERSON, emails: [EMAIL] })).rejects.toThrow(/holds/)
    const now = new Date(T0.getTime() + 30 * 86_400_000)
    const replay = await runErasureReplay(port, now, { erasureLog: log, inventory: personalData, auth })
    expect(replay).toMatchObject({ reopened: 1, failed: 0 })
    const deps = depsFor(port)
    expect((await runPersonalDataRequest(port, harbor, requestId, deps, now)).outcome).toBe('settling')
    const settle = new Date(now.getTime() + PERSONAL_DATA_SETTLE_MS)
    expect((await runPersonalDataRequest(port, harbor, requestId, deps, settle)).outcome).toBe('done')
    await expectPersonErased(superuser, harbor, { id: PERSON, emails: [EMAIL] })
    expect(await getPersonalDataRequest(port, harbor, requestId)).toMatchObject({ state: 'done', pseudonym })
    const kept = await superuser.selectFrom('agreement_acceptances').select('user_id').execute()
    expect(kept.map((row) => row.user_id)).toEqual([pseudonym])
    // Current again: a second tick reopens nothing.
    expect(await runErasureReplay(port, now, { erasureLog: log, inventory: personalData, auth })).toMatchObject({
        reopened: 0,
        resumed: 0,
        reconciled: 0,
    })
}

describe('the replay after a backup restore (contract, real Postgres)', () => {
    test('through the pg driver', async () => {
        const port = createRealDb(server.urlFor(COPIES.pg), CONTRACT_SSL)
        ports.push(port)
        await replayOn(port, COPIES.pg)
    })

    test('through the RDS Data API driver (its emulator)', async () => {
        emulator = new RdsDataEmulator(server.urlFor(COPIES.dataApi))
        const port = createRealDataApiDb({
            resourceArn: EMULATED_ARNS.resourceArn,
            secretArn: EMULATED_ARNS.secretArn,
            database: COPIES.dataApi,
            client: emulator,
        })
        ports.push(port)
        await replayOn(port, COPIES.dataApi)
    })
})
