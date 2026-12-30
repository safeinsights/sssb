import { personalData } from '@sssb/app-config/personal-data'
import { Kysely } from 'kysely'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { logLineMatches } from '../core/log-terms'
import type { AnyAppPersonalData, PersonalDataPolicy } from '../core/personal-data'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import { getPersonalDataRequest } from '../db/personal-data'
import type { DB } from '../db/schema'
import type { DbPort } from '../ports/db'
import type { NotifyDeps } from './notify'
import { ERASURE_STUCK_ATTEMPTS, type PersonalDataAuth, requestErasure, runPersonalDataRequest } from './personal-data'

/**
 * What only operators are told, in an app that says it has none (`staffOrgSlug: null`, safeinsights/sssb#1373): a hold's
 * notice and a stuck erasure's go to nobody, the team that has the slug operators had included, and what is left is the
 * audit event and the line in the log, as under a fixed org source.
 */
vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))
vi.mock('@sssb/app-config/abilities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/app-config/abilities')>()),
    staffOrgSlug: null,
}))

const T0 = new Date('2026-12-01T12:00:00.000Z')
let db: Kysely<DB>
let port: DbPort
let harbor: string
let depot: string

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    harbor = (
        await db
            .insertInto('tenants')
            .values({ slug: 'harbor', name: 'Harbor' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    const teams = await db
        .insertInto('organizations')
        .values(['depot', 'steward'].map((slug) => ({ tenant_id: harbor, slug, name: slug })))
        .returning(['id', 'slug'])
        .execute()
    depot = teams.find((team) => team.slug === 'depot')!.id
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: async () => {},
        migrateToLatest: async () => {},
    } as DbPort
})

afterAll(async () => {
    await db.destroy()
})

it('tells nobody of a hold or of a stuck erasure, and records and logs both', async () => {
    const person = { id: 'person-gone', emails: ['gone@example.test'] }
    const listed: string[] = []
    const auth: PersonalDataAuth = {
        findAccount: async () => ({ ...person, name: 'P' }),
        memberOrgs: async (_tenant, _person, slugs) => slugs.filter((slug) => slug === 'depot'),
        revokeInvites: async () => 0,
        removeFromOrgs: async () => 1,
        deleteAccount: async () => 'deleted',
        // Everyone listed is an admin: an operator by any rule but the seam's.
        listMembers: async (slug) => {
            listed.push(slug)
            return [{ id: `${slug}-lead`, name: 'L', email: 'l@example.test', role: 'admin', status: 'active' }]
        },
    }
    const policy: Partial<PersonalDataPolicy> = {
        selfErase: 'immediate',
        holdDays: 1,
        notifyDuringHold: 'operators',
    }
    const inventory: AnyAppPersonalData = {
        ...(personalData as AnyAppPersonalData),
        policy: { ...personalData.policy, ...policy },
        erase: async () => {
            throw new Error('outside tool down')
        },
    }
    const notify = {
        db: port,
        email: { send: async () => undefined },
        sms: async () => undefined,
    } as unknown as NotifyDeps
    const deps = { db: port, auth, inventory, notify, storage: null, erasureLog: null }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const { request } = await requestErasure(deps, {
        tenantId: harbor,
        orgId: depot,
        actor: { userId: person.id, credential: { kind: 'session', id: null } },
        by: 'self',
        subjectUserId: person.id,
        now: T0,
    })
    expect(request.state).toBe('held')
    let when = new Date(T0.getTime() + 2 * 86_400_000)
    for (let run = 0; run <= ERASURE_STUCK_ATTEMPTS; run++) {
        await runPersonalDataRequest(port, harbor, request.id, deps, when)
        when = new Date((await getPersonalDataRequest(port, harbor, request.id))!.nextRunAt!)
    }

    expect(listed).toEqual([])
    expect(await db.selectFrom('notifications').select('id').execute()).toEqual([])
    const events = await db
        .selectFrom('audit_events')
        .select(['action', 'detail', 'org_id'])
        .where('subject_id', '=', request.id)
        .execute()
    expect(events.map((event) => event.action)).toContain('personal-data.erasure-held')
    expect(events.filter((event) => event.action === 'personal-data.erasure-stuck')).toEqual([
        expect.objectContaining({ detail: expect.objectContaining({ told: 0 }), org_id: depot }),
    ])
    const lines = warn.mock.calls.map((call) => String(call[0])).filter((line) => logLineMatches('erasureStuck', line))
    expect(lines[0]).toContain('told nobody: the tenant has no operator to tell')
})
