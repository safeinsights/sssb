import { emulatedDataApi } from '@sssb/kit/testing/contract'
import type { JobHandler } from '@sssb/kit/ports/jobs'
import { portFor } from '@sssb/tools/ports'
import { sql } from 'kysely'
import { beforeAll, expect, test, vi } from 'vitest'
import { createTicket, updateTicket } from '../../src/domain/db/tickets'
import { closeIdleTicketsHandler } from '../../src/jobs/close-idle-tickets'

/**
 * The nightly sweep beside a person, on real Postgres: the simulated database has one connection, so there the two never
 * overlap. Through the RDS Data API driver, whose calls the second test counts.
 */
const dataApi = emulatedDataApi({ port: portFor('contractPg'), database: 'showcase_contract_sweep' })
const LONG_AGO = '2026-01-05T12:00:00.000Z'

let tenantId: string
let orgId: string

beforeAll(async () => {
    const db = dataApi.db.getDb()
    const tenant = await db
        .insertInto('tenants')
        .values({ slug: 'northwind', name: 'Northwind' })
        .returning('id')
        .executeTakeFirstOrThrow()
    tenantId = tenant.id
    const org = await db
        .insertInto('organizations')
        .values({ tenant_id: tenantId, slug: 'frontline', name: 'Frontline' })
        .returning('id')
        .executeTakeFirstOrThrow()
    orgId = org.id
})

async function waiting(count: number): Promise<string[]> {
    const rows = await dataApi.db.withTenant(tenantId, (trx) =>
        trx
            .insertInto('tickets')
            .values(
                Array.from({ length: count }, () => ({
                    tenant_id: tenantId,
                    org_id: orgId,
                    ref: `T-${crypto.randomUUID()}`,
                    subject: 'Waiting on the customer',
                    body: '',
                    status: 'pending',
                    updated_at: LONG_AGO,
                })),
            )
            .returning('id')
            .execute(),
    )
    return rows.map((row) => row.id)
}

async function sweep(admins = vi.fn(async () => 1)) {
    await closeIdleTicketsHandler({}, {
        db: dataApi.db,
        auth: { listMembers: async () => [] },
        notify: { admins, member: async () => true },
        tenantId,
        orgId,
        jobId: 'job-1',
    } as unknown as Parameters<JobHandler>[1])
    return admins
}

test('a ticket reopened while the sweep waits on it stays open, with no audit row of the sweep’s', async () => {
    const [id] = await waiting(1)
    let swept: Promise<unknown> | undefined
    await dataApi.db.withTenant(tenantId, async (trx) => {
        await trx
            .updateTable('tickets')
            .set({ status: 'open', updated_at: sql`now()` })
            .where('id', '=', id!)
            .execute()
        swept = sweep()
        await expect
            .poll(
                async () =>
                    (
                        await sql<{ n: string }>`
                            SELECT count(*) AS n FROM pg_stat_activity
                            WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(dataApi.db.getDb())
                    ).rows[0]!.n,
                { timeout: 15_000, interval: 25, message: 'the sweep waiting on the held ticket' },
            )
            .toBe('1')
    })
    await swept
    const { ticket, trail } = await dataApi.db.withTenant(tenantId, async (trx) => ({
        ticket: await trx.selectFrom('tickets').select('status').where('id', '=', id!).executeTakeFirstOrThrow(),
        trail: await trx.selectFrom('audit_events').select('id').where('subject_id', '=', id!).execute(),
    }))
    expect(ticket.status).toBe('open')
    expect(trail).toEqual([])
})

// `updated_at` is a bound value (the world clock's, where there is one), so the driver has to type it.
test('a ticket is opened and edited with the time the app writes', async () => {
    const before = Date.now()
    const input = { tenantId, fallbackSlug: 'northwind', orgId, subject: 'Waiting', body: '' }
    const opened = await createTicket(dataApi.db, input)
    const edited = await updateTicket(dataApi.db, tenantId, orgId, opened.id, { status: 'pending' })
    expect(Date.parse(opened.updatedAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(edited!.updatedAt)).toBeGreaterThanOrEqual(Date.parse(opened.updatedAt))
})

test('a full batch takes no more calls than a batch of one', async () => {
    await waiting(1)
    await sweep() // describes each statement's parameters once
    await waiting(2)
    const few = await dataApi.measure(() => sweep())
    await waiting(100)
    const full = await dataApi.measure(() => sweep())
    expect(few.result).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: { count: 2 } }))
    expect(full.result).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: { count: 100 } }))
    expect(full.cost.byKind.work, full.statements.join('\n')).toBe(few.cost.byKind.work)
})
