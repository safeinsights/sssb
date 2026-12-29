import { randomUUID } from 'node:crypto'
import { personalData } from '@sssb/app-config/personal-data'
import { sql } from 'kysely'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { DEFAULT_ERASURE_REPLAY_MAX_ITEMS } from '../db/drain-budget'
import type { StoragePort } from '../ports/storage'
import { emulatedDataApi } from '../testing/contract'
import { type ErasureLogDeps, writeErasureLogEntry } from './erasure-log'
import { runErasureReplay } from './personal-data-replay'

vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

/*
 * THE REPLAY AFTER A RESTORE THAT UNDID THOUSANDS OF ERASURES, over the RDS Data API driver and its emulator
 * (safeinsights/sssb#1355). It used to stop for good past 1,200 to 2,000 of them in a tenant, by the size of the
 * answer that held its targets; and one that could still read them wrote what it had matched with one call a person, all
 * after its deadline. The first test starts from what such a replay left stored, so it is also what a tenant stuck on an
 * earlier release meets on the first tick of this one.
 */

const PEOPLE = 5_000
const KEY = 'e'.repeat(48)
const NOW = new Date('2026-12-29T12:00:00.000Z')
const dataApi = emulatedDataApi({ database: 'sssb_replay_size', delayMs: 0 })
const { db } = dataApi

const objects = new Map<string, Uint8Array>()
/** How many entries were read from the store: the first tick's clock. */
let gets = 0
const store = {
    put: async (key: string, body: string) => void objects.set(key, new TextEncoder().encode(body)),
    get: async (key: string) => {
        gets += 1
        const body = objects.get(key)
        return body ? { body, contentType: 'application/json' } : null
    },
    list: async (prefix: string) => [...objects.keys()].filter((key) => key.startsWith(prefix)).sort(),
} as unknown as StoragePort
const log: ErasureLogDeps = { storage: store, key: async () => KEY }
const deps = { erasureLog: log, inventory: personalData, auth: { findAccount: async () => null } }

let harbor = ''

beforeAll(async () => {
    const raw = db.getDb()
    const named = <T extends 'tenants' | 'organizations'>(table: T, values: Record<string, string>) =>
        raw
            .insertInto(table)
            .values(values as never)
            .returning('id')
            .executeTakeFirstOrThrow()
    harbor = (await named('tenants', { slug: 'harbor', name: 'Harbor' })).id as string
    const depot = (await named('organizations', { tenant_id: harbor, slug: 'depot', name: 'Depot' })).id as string
    // What the restore brought back of each person: an audit row, and a mail from each of their two addresses.
    await sql`INSERT INTO audit_events (tenant_id, org_id, actor_user_id, action, subject_type)
        SELECT ${harbor}::uuid, ${depot}::uuid, 'fixture-erased-' || g, 'docket.filed', 'Docket'
        FROM generate_series(1, ${PEOPLE}::int) g`.execute(raw)
    await sql`INSERT INTO inbound_emails (tenant_id, org_id, from_email, to_email)
        SELECT ${harbor}::uuid, ${depot}::uuid, 'erased-' || g || '@' || host || '.example.test', 'desk@example.test'
        FROM generate_series(1, ${PEOPLE}::int) g, unnest(ARRAY['one', 'two']) host`.execute(raw)
    for (let n = 1; n <= PEOPLE; n += 1) {
        await writeErasureLogEntry(log, {
            tenantId: harbor,
            requestId: randomUUID(),
            userId: `fixture-erased-${n}`,
            emails: [`erased-${n}@one.example.test`, `erased-${n}@two.example.test`],
            pseudonym: `erased:${randomUUID()}`,
            now: NOW,
        })
    }
}, 120_000)

const stored = async (table: 'personal_data_replay_scans' | 'personal_data_replay_targets') =>
    Number(
        (
            await db
                .getDb()
                .selectFrom(table)
                .select((eb) => eb.fn.countAll<string>().as('n'))
                .executeTakeFirstOrThrow()
        ).n,
    )

describe('the replay after a restore that undid 5,000 erasures, over the RDS Data API', () => {
    test('goes on from the targets an earlier release stored and could not read, and reopens every person', async () => {
        // The state it is stuck in: every entry read and stored as a target, its deadline passed before the scan began.
        gets = 0
        const first = await runErasureReplay(db, NOW, deps, {
            maxItems: DEFAULT_ERASURE_REPLAY_MAX_ITEMS,
            deadline: PEOPLE,
            clock: () => gets,
        })
        expect(first).toMatchObject({ reopened: 0, failed: 0, stoppedBy: 'time' })
        expect(await stored('personal_data_replay_targets')).toBe(PEOPLE)

        const ticks: { reopened: number; calls: number }[] = []
        while (ticks.length < 6 && (await stored('personal_data_replay_targets')) > 0) {
            const { result, cost } = await dataApi.measure(() =>
                runErasureReplay(db, NOW, deps, {
                    maxItems: DEFAULT_ERASURE_REPLAY_MAX_ITEMS,
                    deadline: Number.POSITIVE_INFINITY,
                }),
            )
            expect(result.failed).toBe(0)
            ticks.push({ reopened: result.reopened, calls: cost.calls })
        }
        expect(ticks.map((tick) => tick.reopened)).toEqual([1_000, 1_000, 1_000, 1_000, 1_000])
        // The first of them finds all 5,000 people, and no longer writes each with a call of its own.
        expect(ticks[0]!.calls).toBeLessThan(600)

        // Each person once, by their id and both addresses, and nothing of the progress left.
        const requests = await db
            .getDb()
            .selectFrom('personal_data_requests')
            .select(['subject_user_id', 'subject_emails', 'state'])
            .limit(1_000)
            .execute()
        for (const { subject_user_id, subject_emails, state } of requests) {
            const n = subject_user_id!.slice('fixture-erased-'.length)
            expect([state, subject_emails]).toEqual([
                'running',
                [`erased-${n}@one.example.test`, `erased-${n}@two.example.test`],
            ])
        }
        const whole = await sql<{ people: string; whole: string }>`SELECT count(DISTINCT subject_user_id) AS people,
            count(*) FILTER (WHERE cardinality(subject_emails) = 2 AND subject_user_id LIKE 'fixture-erased-%') AS whole
            FROM personal_data_requests`.execute(db.getDb())
        expect(whole.rows).toEqual([{ people: String(PEOPLE), whole: String(PEOPLE) }])
        expect(await stored('personal_data_replay_scans')).toBe(0)
        // Current again: another tick reopens nobody.
        expect(await runErasureReplay(db, NOW, deps)).toMatchObject({ reopened: 0, failed: 0, deferred: 0 })
    }, 120_000)
})
