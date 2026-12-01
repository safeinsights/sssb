import { personalData } from '@sssb/app-config/personal-data'
import { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import type { AppPersonalData, PersonalDataPolicy } from '../core/personal-data'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import { getPersonalDataRequest, type PersonalDataRequest } from '../db/personal-data'
import type { DB } from '../db/schema'
import type { Account, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { ForbiddenError, NotFoundError, PreconditionFailedError } from '../ports/errors'
import type { StoragePort } from '../ports/storage'
import {
    approveRequest,
    cancelRequest,
    PERSONAL_DATA_SETTLE_MS,
    type PersonalDataActor,
    type PersonalDataDeps,
    pauseRequest,
    requestErasure,
    resumeRequest,
    runPersonalDataRequest,
} from './personal-data'

// The notification fan-out's deferred channels (email, sms) reach the adapter registry; this file asserts on the
// durable in-app rows only, as ./notify.test.ts does.
vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

// The service on pglite, against the fixture's inventory (`@sssb/app-config/personal-data`: dockets, docket_stamps and
// docket_watches) and a recording auth port. `withTenant` runs as `app_user`, so the grants and policies hold as on
// real Postgres.
let db: Kysely<DB>
let port: DbPort
let harbor: string
const orgs: Record<string, string> = {}

const T0 = new Date('2026-12-01T12:00:00.000Z')
const DAY_MS = 86_400_000
const at = (ms: number) => new Date(T0.getTime() + ms)

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    const tenant = await db
        .insertInto('tenants')
        .values({ slug: 'harbor', name: 'Harbor' })
        .returning('id')
        .executeTakeFirstOrThrow()
    harbor = tenant.id
    for (const slug of ['depot', 'annex', 'steward']) {
        const org = await db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug, name: slug })
            .returning('id')
            .executeTakeFirstOrThrow()
        orgs[slug] = org.id
    }
    // A second tenant with an org of its own: nothing an erasure in harbor does may reach it.
    const lakeside = await db
        .insertInto('tenants')
        .values({ slug: 'lakeside', name: 'Lakeside' })
        .returning('id')
        .executeTakeFirstOrThrow()
    await db.insertInto('organizations').values({ tenant_id: lakeside.id, slug: 'wharf', name: 'wharf' }).execute()
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
})

afterAll(async () => {
    await db.destroy()
})

/** The roster every test shares: who is in which org, as the auth port lists them. */
const member = (id: string, role: Membership['role']): Membership => ({
    id,
    name: id,
    email: `${id}@example.test`,
    role,
    status: 'active',
})
const ROSTER: Record<string, Membership[]> = {
    depot: [member('fixture-lead', 'admin'), member('fixture-hand', 'staff'), member('fixture-crew', 'member')],
    annex: [member('fixture-lead', 'admin'), member('fixture-hand', 'member')],
    steward: [member('fixture-steward', 'admin'), member('fixture-desk', 'member')],
}

/** A recording auth port: the accounts it finds, and every personal-data call it gets, in order. */
function recordingAuth() {
    const calls: string[] = []
    const accounts = new Map<string, Account>()
    const failures = { removeFromOrgs: 0 }
    const onDelete: ((userId: string) => Promise<void>)[] = []
    const roster: Record<string, Membership[]> = structuredClone(ROSTER)
    return {
        calls,
        accounts,
        failures,
        onDelete,
        roster,
        auth: {
            async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
                calls.push('find')
                if (tenantSlug !== 'harbor' || !('id' in lookup)) return null
                return accounts.get(lookup.id) ?? null
            },
            async revokeInvites(email: string) {
                calls.push(`revoke:${email}`)
                return 0
            },
            async removeFromOrgs(_tenantSlug: string, _userId: string, orgSlugs: readonly string[]) {
                if (failures.removeFromOrgs > 0) {
                    failures.removeFromOrgs -= 1
                    // The message names the person: it must never reach `last_error`.
                    throw new Error('provider refused gone@example.test')
                }
                calls.push(`remove:${[...orgSlugs].join(',')}`)
                return 0
            },
            async deleteAccount(_tenantSlug: string, userId: string) {
                calls.push('delete')
                for (const check of onDelete) await check(userId)
                return 'deleted' as const
            },
            async listMembers(orgSlug: string) {
                return roster[orgSlug] ?? []
            },
        },
    }
}

let auth: ReturnType<typeof recordingAuth>
let counter = 0
let person: string

/** A fresh person of harbor, member of depot, with one docket and one notification to them. */
async function newPerson(emails = [`p${counter + 1}@example.test`]): Promise<string> {
    counter += 1
    const id = `fixture-gone-${counter}`
    auth.accounts.set(id, { id, name: 'Gone', emails })
    auth.roster['depot']!.push(member(id, 'member'))
    await db
        .insertInto('dockets')
        .values({ tenant_id: harbor, org_id: orgs['depot']!, label: 'l', body: 'b', created_by_user_id: id })
        .execute()
    await db
        .insertInto('notifications')
        .values({ tenant_id: harbor, org_id: orgs['depot']!, recipient_user_id: id, kind: 'org.invited', payload: {} })
        .execute()
    return id
}

const withPolicy = (policy: Partial<PersonalDataPolicy>, extra: Partial<AppPersonalData> = {}): AppPersonalData => ({
    ...personalData,
    ...extra,
    policy: { ...personalData.policy, ...policy },
})

function deps(inventory: AppPersonalData = personalData, storage: StoragePort | null = null): PersonalDataDeps {
    return {
        db: port,
        auth: auth.auth,
        storage,
        inventory,
        notify: { db: port, email: { send: async () => undefined }, sms: async () => undefined },
    }
}

const OPERATOR = { userId: 'fixture-steward', credential: { kind: 'session' as const, id: null } }

/** The lifecycle's order, for events recorded in the same instant (two writes can share the clock's tick). */
const VERB_ORDER = ['requested', 'held', 'paused', 'resumed', 'cancelled', 'erased'].map(
    (verb) => `personal-data.erasure-${verb}`,
)

async function auditRows(requestId: string) {
    const rows = await db
        .selectFrom('audit_events')
        .select(['at', 'action', 'actor_user_id', 'org_id', 'credential_kind', 'detail'])
        .where('subject_type', '=', 'PersonalDataRequest')
        .where('subject_id', '=', requestId)
        .execute()
    return rows
        .sort(
            (a, b) =>
                new Date(a.at).getTime() - new Date(b.at).getTime() ||
                VERB_ORDER.indexOf(a.action) - VERB_ORDER.indexOf(b.action),
        )
        .map((row) => ({
            action: row.action,
            actor_user_id: row.actor_user_id,
            org_id: row.org_id,
            credential_kind: row.credential_kind,
            detail: row.detail,
        }))
}

async function heldNotices(requestId: string) {
    const rows = await db
        .selectFrom('notifications')
        .select(['recipient_user_id', 'org_id', 'payload'])
        .where('kind', '=', 'personal-data.erasure-held')
        .execute()
    return rows.filter((row) => (row.payload as { requestId?: string }).requestId === requestId)
}

const operatorRequest = (subjectUserId: string, inventory?: AppPersonalData, orgId = orgs['steward']!) =>
    requestErasure(deps(inventory), {
        tenantId: harbor,
        tenantSlug: 'harbor',
        orgId,
        actor: OPERATOR,
        by: 'operator',
        subjectUserId,
        now: T0,
    })

const reread = async (id: string): Promise<PersonalDataRequest> => (await getPersonalDataRequest(port, harbor, id))!

beforeEach(async () => {
    auth = recordingAuth()
    person = await newPerson()
})

describe('requestErasure', () => {
    it("opens a person's own request as requested under selfErase 'request', recorded as their pseudonym", async () => {
        const { request, created } = await requestErasure(deps(), {
            tenantId: harbor,
            tenantSlug: 'harbor',
            orgId: orgs['depot']!,
            actor: { userId: person, credential: { kind: 'session', id: null } },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        expect(created).toBe(true)
        expect(request.state).toBe('requested')
        expect(request.subjectEmails).toEqual([`p${counter}@example.test`])
        expect(request.pseudonym).toMatch(/^erased:[0-9a-f-]{36}$/)
        expect(request.unlinked).toMatch(/^erased:[0-9a-f-]{36}$/)
        expect(request.holdUntil).toBeNull()
        // The audit layer takes an `erased:<uuid>` actor: the person's id is never written.
        expect(await auditRows(request.id)).toEqual([
            {
                action: 'personal-data.erasure-requested',
                actor_user_id: request.pseudonym,
                org_id: orgs['depot'],
                credential_kind: 'session',
                detail: { by: 'self' },
            },
        ])
        expect(await heldNotices(request.id)).toEqual([])
    })

    it("holds a person's own request at once under selfErase 'immediate'", async () => {
        const { request } = await requestErasure(deps(withPolicy({ selfErase: 'immediate' })), {
            tenantId: harbor,
            tenantSlug: 'harbor',
            orgId: orgs['depot']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        expect(request.state).toBe('held')
        expect(request.holdUntil).toBe(at(3 * DAY_MS).toISOString())
        expect(request.nextRunAt).toBe(request.holdUntil)
        const rows = await auditRows(request.id)
        expect(rows.map((row) => [row.action, row.actor_user_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym],
            ['personal-data.erasure-held', request.pseudonym],
        ])
    })

    it("refuses a person's own request under selfErase 'none', and a 'self' request for someone else", async () => {
        const self = (inventory: AppPersonalData, actor: string) =>
            requestErasure(deps(inventory), {
                tenantId: harbor,
                tenantSlug: 'harbor',
                orgId: orgs['depot']!,
                actor: { userId: actor },
                by: 'self',
                subjectUserId: person,
                now: T0,
            })
        await expect(self(withPolicy({ selfErase: 'none' }), person)).rejects.toThrow(ForbiddenError)
        await expect(self(withPolicy({ selfErase: 'immediate' }), 'fixture-crew')).rejects.toThrow(ForbiddenError)
        expect(
            await db.selectFrom('personal_data_requests').select('id').where('subject_user_id', '=', person).execute(),
        ).toEqual([])
        // An operator may still erase them.
        expect((await operatorRequest(person, withPolicy({ selfErase: 'none' }))).request.state).toBe('held')
    })

    it('refuses a person the auth port cannot find in the tenant', async () => {
        await expect(operatorRequest('fixture-nobody')).rejects.toThrow(NotFoundError)
    })

    it('converges on the open request: a second ask changes nothing and records nothing', async () => {
        const first = await operatorRequest(person)
        const second = await operatorRequest(person)
        expect(second.created).toBe(false)
        expect(second.request).toEqual(first.request)
        expect((await auditRows(first.request.id)).map((row) => row.action)).toEqual([
            'personal-data.erasure-requested',
            'personal-data.erasure-held',
        ])
        expect(await heldNotices(first.request.id)).toHaveLength(3)
    })
})

describe('notifications during the hold', () => {
    const recipients = async (requestId: string) =>
        (await heldNotices(requestId)).map((row) => [row.recipient_user_id, row.org_id]).sort()

    it("'team-admins': the admins of each of the person's teams, and the operators, each once", async () => {
        // The person is in depot (and now annex too): depot's admins, annex's, and the steward org's members, but not
        // the operator who asked.
        auth.roster['annex']!.push(member(person, 'member'))
        const { request } = await operatorRequest(person)
        expect(await recipients(request.id)).toEqual([
            ['fixture-desk', orgs['steward']],
            ['fixture-hand', orgs['depot']],
            ['fixture-lead', orgs['annex']],
        ])
        const [notice] = await heldNotices(request.id)
        expect(notice!.payload).toEqual({
            requestId: request.id,
            email: `p${counter}@example.test`,
            holdUntil: at(3 * DAY_MS)
                .toISOString()
                .slice(0, 10),
        })
    })

    it("'operators': the operators only; 'none': nobody", async () => {
        const { request } = await operatorRequest(person, withPolicy({ notifyDuringHold: 'operators' }))
        expect(await recipients(request.id)).toEqual([['fixture-desk', orgs['steward']]])
        const other = await newPerson()
        const quiet = await operatorRequest(other, withPolicy({ notifyDuringHold: 'none' }))
        expect(await recipients(quiet.request.id)).toEqual([])
    })

    it('never tells the person about themselves', async () => {
        auth.roster['depot']!.push(member('fixture-gone-admin', 'admin'))
        auth.accounts.set('fixture-gone-admin', { id: 'fixture-gone-admin', name: null, emails: ['ga@example.test'] })
        const { request } = await operatorRequest('fixture-gone-admin')
        expect((await recipients(request.id)).map(([id]) => id)).not.toContain('fixture-gone-admin')
    })
})

describe('the moves', () => {
    const selfRequest = async () =>
        (
            await requestErasure(deps(), {
                tenantId: harbor,
                tenantSlug: 'harbor',
                orgId: orgs['annex']!,
                actor: { userId: person },
                by: 'self',
                subjectUserId: person,
                now: T0,
            })
        ).request
    const input = (requestId: string, actor: PersonalDataActor = OPERATOR) => ({ tenantId: harbor, requestId, actor })

    it('approves a requested request into the hold, counted from the approval, recorded in the org it was opened from', async () => {
        const request = await selfRequest()
        const approved = await approveRequest(deps(), { ...input(request.id), now: at(DAY_MS) })
        expect(approved.state).toBe('held')
        expect(approved.holdUntil).toBe(at(4 * DAY_MS).toISOString())
        expect(approved.nextRunAt).toBe(approved.holdUntil)
        const rows = await auditRows(request.id)
        expect(rows.map((row) => [row.action, row.actor_user_id, row.org_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym, orgs['annex']],
            ['personal-data.erasure-held', 'fixture-steward', orgs['annex']],
        ])
        expect(await heldNotices(request.id)).not.toEqual([])
        await expect(approveRequest(deps(), input(request.id))).rejects.toThrow(PreconditionFailedError)
        await expect(approveRequest(deps(), input('00000000-0000-4000-8000-000000000000'))).rejects.toThrow(
            NotFoundError,
        )
    })

    it('pauses with a reason code, and resumes where it was: held with its hold kept, or requested', async () => {
        const { request } = await operatorRequest(person)
        await expect(pauseRequest(deps(), { ...input(request.id), reason: 'Hand over!' })).rejects.toThrow(
            ForbiddenError,
        )
        const paused = await pauseRequest(deps(), {
            ...input(request.id, { userId: 'fixture-lead' }),
            reason: 'handover',
        })
        expect(paused.state).toBe('paused')
        expect(paused.pauseReason).toBe('handover')
        await expect(pauseRequest(deps(), { ...input(request.id), reason: 'again' })).rejects.toThrow(
            PreconditionFailedError,
        )
        // A paused request is not run, even past its hold.
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(), at(5 * DAY_MS))).outcome).toBe('skipped')
        const resumed = await resumeRequest(deps(), input(request.id))
        expect(resumed.state).toBe('held')
        expect(resumed.holdUntil).toBe(request.holdUntil)
        expect(resumed.nextRunAt).toBe(request.holdUntil)
        expect(resumed.pauseReason).toBeNull()
        await expect(resumeRequest(deps(), input(request.id))).rejects.toThrow(PreconditionFailedError)
        const rows = await auditRows(request.id)
        expect(rows.slice(2).map((row) => [row.action, row.actor_user_id, row.detail])).toEqual([
            ['personal-data.erasure-paused', 'fixture-lead', { reason: 'handover' }],
            ['personal-data.erasure-resumed', 'fixture-steward', { to: 'held' }],
        ])

        const other = await newPerson()
        const waiting = (
            await requestErasure(deps(), {
                tenantId: harbor,
                tenantSlug: 'harbor',
                orgId: orgs['depot']!,
                actor: { userId: other },
                by: 'self',
                subjectUserId: other,
                now: T0,
            })
        ).request
        await pauseRequest(deps(), { ...input(waiting.id), reason: 'check' })
        expect((await resumeRequest(deps(), input(waiting.id))).state).toBe('requested')
    })

    it('cancels before it runs, as the person (their pseudonym) or an operator; never while running or settling', async () => {
        const request = await selfRequest()
        const cancelled = await cancelRequest(deps(), input(request.id, { userId: person }))
        expect(cancelled.state).toBe('cancelled')
        expect(cancelled.unlinked).toBeNull()
        const rows = await auditRows(request.id)
        expect(rows.at(-1)).toMatchObject({
            action: 'personal-data.erasure-cancelled',
            actor_user_id: request.pseudonym,
        })
        await expect(cancelRequest(deps(), input(request.id))).rejects.toThrow(PreconditionFailedError)

        const other = await newPerson()
        const zero = withPolicy({ holdDays: 0 })
        const { request: running } = await operatorRequest(other, zero)
        auth.failures.removeFromOrgs = 1
        expect((await runPersonalDataRequest(port, harbor, running.id, deps(zero), T0)).outcome).toBe('failed')
        expect((await reread(running.id)).state).toBe('running')
        await expect(cancelRequest(deps(), input(running.id))).rejects.toThrow(PreconditionFailedError)
        expect((await runPersonalDataRequest(port, harbor, running.id, deps(zero), at(DAY_MS))).outcome).toBe(
            'settling',
        )
        await expect(cancelRequest(deps(), input(running.id))).rejects.toThrow(PreconditionFailedError)
        await expect(pauseRequest(deps(), { ...input(running.id), reason: 'late' })).rejects.toThrow(
            PreconditionFailedError,
        )
    })
})

describe('runPersonalDataRequest', () => {
    const zero = withPolicy({ holdDays: 0 })
    const dockets = (userId: string) =>
        db.selectFrom('dockets').select('created_by_user_id').where('created_by_user_id', '=', userId).execute()
    const theirNotifications = (userId: string) =>
        db.selectFrom('notifications').select('id').where('recipient_user_id', '=', userId).execute()

    it('does nothing before the hold is over', async () => {
        const { request } = await operatorRequest(person)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), at(DAY_MS))).toEqual({
            outcome: 'skipped',
            state: 'held',
        })
        expect(auth.calls.filter((call) => call !== 'find')).toEqual([])
    })

    it('with a hold of 0, runs at once: the first pass, then 15 minutes later the settle pass, then done', async () => {
        const hookCalls: string[] = []
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async ({ subject }) => {
                    hookCalls.push(subject.userId)
                    return 'done'
                },
            },
        )
        // deleteAccount comes last: by then the inventory's rows and the framework's are already erased.
        auth.onDelete.push(async (userId) => {
            expect(await dockets(userId)).toEqual([])
            expect(await theirNotifications(userId)).toEqual([])
        })
        const { request } = await operatorRequest(person, inventory)
        expect(request.state).toBe('held')

        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toEqual({
            outcome: 'settling',
        })
        const settling = await reread(request.id)
        expect(settling.state).toBe('settling')
        expect(settling.nextRunAt).toBe(at(PERSONAL_DATA_SETTLE_MS).toISOString())
        const firstPass = auth.calls.filter((call) => call !== 'find')
        expect(firstPass).toEqual(['remove:annex,depot,steward', `revoke:p${counter}@example.test`, 'delete'])
        // Not due yet: nothing runs.
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000))).outcome).toBe(
            'skipped',
        )

        expect(
            await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(PERSONAL_DATA_SETTLE_MS)),
        ).toEqual({ outcome: 'done' })
        // Steps 3 to 5 again, and the account is deleted once, on the first pass.
        expect(auth.calls.filter((call) => call !== 'find')).toEqual([
            ...firstPass,
            'remove:annex,depot,steward',
            `revoke:p${counter}@example.test`,
        ])
        expect(hookCalls).toEqual([person, person])
        const done = await reread(request.id)
        expect(done).toMatchObject({ state: 'done', subjectUserId: null, subjectEmails: null, unlinked: null })
        expect(done.pseudonym).toBe(request.pseudonym)
        const [docket] = await db
            .selectFrom('dockets')
            .select('created_by_user_id')
            .where('created_by_user_id', '=', request.unlinked!)
            .execute()
        expect(docket).toBeDefined()
        // Recorded as the operator who started it, in the org it was opened from.
        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id, row.org_id])).toEqual([
            ['personal-data.erasure-requested', 'fixture-steward', orgs['steward']],
            ['personal-data.erasure-held', 'fixture-steward', orgs['steward']],
            ['personal-data.erasure-erased', 'fixture-steward', orgs['steward']],
        ])
        // A done request does not run again.
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(DAY_MS))).outcome).toBe(
            'skipped',
        )
    })

    it("records the tick's events of a request the person started as their pseudonym", async () => {
        const inventory = withPolicy({ selfErase: 'immediate', holdDays: 0 })
        const { request } = await requestErasure(deps(inventory), {
            tenantId: harbor,
            tenantSlug: 'harbor',
            orgId: orgs['annex']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(PERSONAL_DATA_SETTLE_MS))
        const done = await reread(request.id)
        expect(done.state).toBe('done')
        expect(done.requestedBy).toBe(request.pseudonym)
        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id, row.org_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym, orgs['annex']],
            ['personal-data.erasure-held', request.pseudonym, orgs['annex']],
            ['personal-data.erasure-erased', request.pseudonym, orgs['annex']],
        ])
    })

    it('blocks while the precheck says not yet, retries after the backoff, and goes on once it passes', async () => {
        let verdict: { ok: true } | { ok: false; reason: string } = { ok: false, reason: 'owns-live-content' }
        const inventory = withPolicy({ holdDays: 0 }, { precheck: async () => verdict })
        const { request } = await operatorRequest(person, inventory)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toEqual({
            outcome: 'blocked',
            reason: 'owns-live-content',
        })
        const blocked = await reread(request.id)
        expect(blocked).toMatchObject({
            state: 'blocked',
            lastError: 'owns-live-content',
            attempts: 1,
            nextRunAt: at(60_000).toISOString(),
        })
        // Nothing erased: the precheck runs first.
        expect(await dockets(person)).toHaveLength(1)
        expect(auth.calls.filter((call) => call !== 'find')).toEqual([])
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(30_000))).outcome).toBe(
            'skipped',
        )
        // Still blocked, a longer backoff; a reason that is not a code is recorded as `precheck`.
        verdict = { ok: false, reason: 'Owns live content!' }
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000))
        expect(await reread(request.id)).toMatchObject({
            state: 'blocked',
            lastError: 'precheck',
            attempts: 2,
            nextRunAt: at(60_000 + 5 * 60_000).toISOString(),
        })
        verdict = { ok: true }
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000 + 5 * 60_000))).outcome,
        ).toBe('settling')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', lastError: null })
        // An operator may cancel a blocked request; this one has moved on.
        await expect(
            cancelRequest(deps(), { tenantId: harbor, requestId: request.id, actor: OPERATOR }),
        ).rejects.toThrow(PreconditionFailedError)
    })

    it('an operator can cancel a blocked request', async () => {
        const inventory = withPolicy(
            { holdDays: 0 },
            { precheck: async () => ({ ok: false as const, reason: 'not-yet' }) },
        )
        const { request } = await operatorRequest(person, inventory)
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)
        const cancelled = await cancelRequest(deps(), { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        expect(cancelled.state).toBe('cancelled')
    })

    it("leaves the request running, backed off, while the app's erase hook answers pending", async () => {
        let answer: 'pending' | 'done' = 'pending'
        const inventory = withPolicy({ holdDays: 0 }, { erase: async () => answer })
        const { request } = await operatorRequest(person, inventory)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toEqual({
            outcome: 'pending',
            state: 'running',
        })
        expect(await reread(request.id)).toMatchObject({
            state: 'running',
            attempts: 1,
            lastError: 'step-4.pending',
            nextRunAt: at(60_000).toISOString(),
        })
        expect(auth.calls).not.toContain('delete')
        answer = 'done'
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000))).outcome).toBe(
            'settling',
        )
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it("records a failing step's code, never its message, backs off, and succeeds on the retry", async () => {
        const { request } = await operatorRequest(person, zero)
        auth.failures.removeFromOrgs = 2
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-3.auth',
        })
        expect(await reread(request.id)).toMatchObject({
            state: 'running',
            attempts: 1,
            lastError: 'step-3.auth',
            nextRunAt: at(60_000).toISOString(),
        })
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(59_000))).outcome).toBe('skipped')
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(60_000))).outcome).toBe('failed')
        expect(await reread(request.id)).toMatchObject({
            attempts: 2,
            nextRunAt: at(60_000 + 5 * 60_000).toISOString(),
        })
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(60_000 + 5 * 60_000))).outcome,
        ).toBe('settling')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', lastError: null, attempts: 2 })
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it('a run that fails in the settle pass stays settling, and runs the settle pass again', async () => {
        const { request } = await operatorRequest(person, zero)
        await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)
        auth.failures.removeFromOrgs = 1
        const settleAt = at(PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), settleAt)).outcome).toBe('failed')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', lastError: 'step-3.auth', attempts: 1 })
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(PERSONAL_DATA_SETTLE_MS + 60_000)))
                .outcome,
        ).toBe('done')
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it('two runs at once: only one claims the request', async () => {
        const { request } = await operatorRequest(person, zero)
        const outcomes = await Promise.all([
            runPersonalDataRequest(port, harbor, request.id, deps(zero), T0),
            runPersonalDataRequest(port, harbor, request.id, deps(zero), T0),
        ])
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(['settling', 'skipped'])
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it('erases an address the provider verified after the request opened', async () => {
        const { request } = await operatorRequest(person, zero)
        const late = 'late@example.test'
        auth.accounts.set(person, { id: person, name: null, emails: [`p${counter}@example.test`, late] })
        await db
            .insertInto('notifications')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                recipient_user_id: 'fixture-lead',
                kind: 'org.invited',
                payload: { email: late, role: 'member', orgName: 'depot' },
            })
            .execute()
        await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)
        expect((await reread(request.id)).subjectEmails).toEqual([`p${counter}@example.test`, late])
        expect(auth.calls).toContain(`revoke:${late}`)
        const payloads = (
            await db
                .selectFrom('notifications')
                .select('payload')
                .where('recipient_user_id', '=', 'fixture-lead')
                .execute()
        ).map((row) => row.payload as { email?: string })
        expect(payloads.some((payload) => payload.email === late)).toBe(false)
    })

    it("drops the person's exports: cancels an open one, deletes a finished one's copy and expires it", async () => {
        const deleted: string[][] = []
        const storage = { delete: async (keys: readonly string[]) => void deleted.push([...keys]) } as StoragePort
        const [open, finished] = await db
            .insertInto('personal_data_requests')
            .values([
                { tenant_id: harbor, kind: 'export', state: 'held', subject_user_id: person, requested_by: person },
                {
                    tenant_id: harbor,
                    kind: 'export',
                    state: 'done',
                    subject_user_id: person,
                    requested_by: person,
                    artifact_key: `exports/${person}.zip`,
                },
            ])
            .returning('id')
            .execute()
        const { request } = await operatorRequest(person, zero)
        await runPersonalDataRequest(port, harbor, request.id, deps(zero, storage), T0)
        expect(deleted).toEqual([[`exports/${person}.zip`]])
        expect(await reread(open!.id)).toMatchObject({ state: 'cancelled' })
        expect(await reread(finished!.id)).toMatchObject({ state: 'expired', artifactKey: null, subjectUserId: null })
    })

    it('ignores an export request, and a request that does not exist', async () => {
        const [row] = await db
            .insertInto('personal_data_requests')
            .values({
                tenant_id: harbor,
                kind: 'export',
                state: 'running',
                subject_user_id: person,
                requested_by: person,
            })
            .returning('id')
            .execute()
        expect(await runPersonalDataRequest(port, harbor, row!.id, deps(), T0)).toEqual({
            outcome: 'skipped',
            state: 'running',
        })
        expect(await runPersonalDataRequest(port, harbor, '00000000-0000-4000-8000-000000000000', deps(), T0)).toEqual({
            outcome: 'skipped',
            state: null,
        })
    })
})
