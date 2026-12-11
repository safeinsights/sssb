import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveAuditActor } from '../core/audit'
import { simulatedProviderOrgId } from '../core/org-binding'
import { chainDirectories, type DirectoryEntry, type PeopleDirectoryReader } from '../core/people-directory'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthPort, AuthUser, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { ForbiddenError } from '../ports/errors'
import { makeTestTmpDir } from '../testing/tmp-dir'

// Names for people by id in the session's own team (safeinsights/sssb#474, #469): who may ask under each org source,
// what each source names, in which order, and what is never asked.
const tmp = makeTestTmpDir('app-people-names-')
const ENV_KEYS = ['AUTH_TENANCY', 'AUTH_TENANT_SLUG', 'AUTH_ORG_SOURCE', 'AUTH_HOME_ORG_SLUG', 'AUTH_DEFAULT_ROLE']
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(() => {
    for (const key of [...ENV_KEYS, 'AUTH_PEOPLE_DIRECTORY']) delete process.env[key]
})

const MEMBER: AuthUser = {
    id: 'fixture-crew',
    name: 'Cy Rigger',
    email: 'cy.rigger@example.test',
    emailVerified: true,
    locale: 'es',
    role: 'member',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}

const DEPOT: Membership[] = [
    { id: 'fixture-lead', name: 'Ada Keeper', email: 'ada.keeper@example.test', role: 'admin', status: 'active' },
    { id: 'fixture-crew', name: 'Cy Rigger', email: 'cy.rigger@example.test', role: 'member', status: 'active' },
    { id: 'inv_pending', name: null, email: 'invited@example.test', role: 'member', status: 'invited' },
]

/** Under a fixed org source with the given role: everyone in `depot` of `harbor`. */
function fixedSource(role: 'none' | 'restricted' = 'none'): void {
    Object.assign(process.env, {
        AUTH_TENANCY: 'single',
        AUTH_TENANT_SLUG: 'harbor',
        AUTH_ORG_SOURCE: 'fixed',
        AUTH_HOME_ORG_SLUG: 'depot',
        AUTH_DEFAULT_ROLE: role,
    })
}

let db: DbPort
let tenantId: string
let depot: string
let annex: string

beforeAll(async () => {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    db = fakeDb
    tenantId = (await tenantIdForSlug(db, 'harbor'))!
    depot = (await orgIdForSlug(db, tenantId, 'depot'))!
    annex = (await orgIdForSlug(db, tenantId, 'annex'))!
})

beforeEach(async () => {
    await db.getDb().deleteFrom('people_directory').execute()
})

/** A directory row, as the recording would write it. */
async function recorded(userId: string, name: string, orgId: string, providerOrgId: string | null): Promise<void> {
    await db
        .getDb()
        .insertInto('people_directory')
        .values({
            tenant_id: tenantId,
            org_id: orgId,
            user_id: userId,
            provider_org_id: providerOrgId,
            name,
            email: `${userId}@example.test`,
        })
        .execute()
}

/** A member list that records each call. */
function auth(members: Membership[] = DEPOT): Pick<AuthPort, 'listMembers'> & { asked: string[] } {
    const asked: string[] = []
    return {
        asked,
        listMembers: async (orgSlug) => {
            asked.push(orgSlug)
            return orgSlug === 'depot' ? members : []
        },
    }
}

/** An app's own people, recording what it was asked. */
function appPeople(entries: Record<string, string>): PeopleDirectoryReader & { asked: string[][] } {
    const asked: string[][] = []
    return {
        asked,
        lookup: async (_scope, ids) => {
            asked.push([...ids])
            return new Map(
                Object.entries(entries).map(([id, name]): [string, DirectoryEntry] => [id, { id, name, email: null }]),
            )
        },
    }
}

const names = (people: ReadonlyMap<string, DirectoryEntry>) =>
    Object.fromEntries([...people.values()].map((person) => [person.id, person.name]))

describe("under the provider's organizations", () => {
    it('names current members, then former members of the team from the directory, then the app’s people', async () => {
        const { loadPeopleNames } = await import('./people-names')
        await recorded('fixture-gone', 'Former Member', depot, simulatedProviderOrgId('depot'))
        await recorded('fixture-crew', 'Old Name', depot, simulatedProviderOrgId('depot'))
        const app = appPeople({ 'fixture-app': 'From The App', 'fixture-extra': 'Not Asked About' })
        const result = await loadPeopleNames(
            { db, auth: auth() },
            MEMBER,
            ['fixture-crew', 'fixture-gone', 'fixture-app', 'erased:6f1c', 'system:scheduler', 'inv_pending', ''],
            { appPeople: app },
        )
        expect(result.orgId).toBe(depot)
        expect(names(result.people)).toEqual({
            // The member list wins: it is the person as the team holds them now.
            'fixture-crew': 'Cy Rigger',
            'fixture-gone': 'Former Member',
            'fixture-app': 'From The App',
        })
        // The app is asked only about the ids still unnamed; never a pseudonym, a machine or an invitation's id as a person.
        expect(app.asked).toEqual([['fixture-app', 'inv_pending']])
    })

    it("never names someone from another team's rows, or from rows recorded under another binding", async () => {
        const { loadPeopleNames } = await import('./people-names')
        await recorded('fixture-annex-only', 'Annex Person', annex, simulatedProviderOrgId('annex'))
        await recorded('fixture-rebound', 'Old Binding', depot, 'org_previous')
        const result = await loadPeopleNames({ db, auth: auth([]) }, MEMBER, ['fixture-annex-only', 'fixture-rebound'])
        expect(result.people.size).toBe(0)
    })

    it('refuses a person placed in the team without standing, before reading anything', async () => {
        const { loadPeopleNames } = await import('./people-names')
        const { peopleDirectoryOf } = await import('../adapters/people-directory')
        await recorded('fixture-gone', 'Former Member', depot, simulatedProviderOrgId('depot'))
        const directory = vi.spyOn(peopleDirectoryOf(db), 'lookup')
        const members = auth()
        try {
            await expect(
                loadPeopleNames({ db, auth: members }, { ...MEMBER, role: 'none' }, ['fixture-gone', 'fixture-lead']),
            ).rejects.toBeInstanceOf(ForbiddenError)
            expect(members.asked).toEqual([])
            expect(directory).not.toHaveBeenCalled()
        } finally {
            directory.mockRestore()
        }
    })

    it('reads no directory for a team with no binding', async () => {
        const { loadPeopleNames } = await import('./people-names')
        await recorded('fixture-gone', 'Former Member', depot, null)
        await db.getDb().updateTable('organizations').set({ provider_org_id: null }).where('id', '=', depot).execute()
        try {
            const result = await loadPeopleNames({ db, auth: auth([]) }, MEMBER, ['fixture-gone'])
            expect(result.people.size).toBe(0)
        } finally {
            await db
                .getDb()
                .updateTable('organizations')
                .set({ provider_org_id: simulatedProviderOrgId('depot') })
                .where('id', '=', depot)
                .execute()
        }
    })

    it('refuses authorizedByApp: SSSB’s rule decides here', async () => {
        const { loadPeopleNames } = await import('./people-names')
        await expect(
            loadPeopleNames({ db, auth: auth() }, MEMBER, ['fixture-lead'], { authorizedByApp: true }),
        ).rejects.toThrow(/authorizedByApp is for a fixed org source only/)
    })
})

describe('under a fixed org source', () => {
    it('names from the directory, then the app’s people, for a caller the app authorized', async () => {
        fixedSource()
        const { loadPeopleNames } = await import('./people-names')
        await recorded('fixture-seen', 'Seen Person', depot, null)
        // A row the home org's binding would match, were it read under one: a fixed org source records under none.
        await recorded('fixture-bound', 'Bound Row', depot, simulatedProviderOrgId('depot'))
        const app = appPeople({ 'fixture-app': 'From The App' })
        const someone = { ...MEMBER, role: 'none' as const, restricted: true }
        const result = await loadPeopleNames(
            { db, auth: auth([]) },
            someone,
            ['fixture-seen', 'fixture-bound', 'fixture-app'],
            { appPeople: app, authorizedByApp: true },
        )
        expect(names(result.people)).toEqual({ 'fixture-seen': 'Seen Person', 'fixture-app': 'From The App' })
    })

    it('without authorizedByApp: refuses none, and names nobody for restricted, whatever the directory holds', async () => {
        const { loadPeopleNames } = await import('./people-names')
        await recorded('fixture-seen', 'Seen Person', depot, null)
        const app = appPeople({ 'fixture-seen': 'From The App' })
        fixedSource('none')
        await expect(
            loadPeopleNames({ db, auth: auth([]) }, { ...MEMBER, role: 'none', restricted: true }, ['fixture-seen']),
        ).rejects.toBeInstanceOf(ForbiddenError)
        fixedSource('restricted')
        const result = await loadPeopleNames(
            { db, auth: auth([]) },
            { ...MEMBER, role: 'restricted', restricted: true },
            ['fixture-seen'],
            { appPeople: app },
        )
        expect(result.people.size).toBe(0)
        expect(app.asked).toEqual([])
    })
})

describe('whatever the source', () => {
    it('names nobody from the directory when it is off', async () => {
        process.env['AUTH_PEOPLE_DIRECTORY'] = 'off'
        const { loadPeopleNames } = await import('./people-names')
        await recorded('fixture-gone', 'Former Member', depot, simulatedProviderOrgId('depot'))
        const result = await loadPeopleNames({ db, auth: auth([]) }, MEMBER, ['fixture-gone'])
        expect(result.people.size).toBe(0)
    })

    it('takes at most 500 ids', async () => {
        const { loadPeopleNames } = await import('./people-names')
        const many = Array.from({ length: 501 }, (_, i) => `user_${i}`)
        await expect(loadPeopleNames({ db, auth: auth() }, MEMBER, many)).rejects.toThrow(/at most 500 ids/)
    })
})

describe('loadAuditActors with ids', () => {
    it('names a former member on their own team’s rows, and never an erased person', async () => {
        const { loadAuditActors } = await import('./audit-actors')
        await recorded('fixture-gone', 'Former Member', depot, simulatedProviderOrgId('depot'))
        const actors = await loadAuditActors({ db, auth: auth() }, MEMBER, {
            ids: ['fixture-gone', 'fixture-lead', 'erased:6f1c2a90-0000-4000-8000-000000000000'],
        })
        expect(resolveAuditActor({ orgId: depot, actorUserId: 'fixture-gone' }, actors)).toEqual({
            kind: 'person',
            id: 'fixture-gone',
            label: 'Former Member',
        })
        expect(resolveAuditActor({ orgId: depot, actorUserId: 'fixture-lead' }, actors)).toMatchObject({
            label: 'Ada Keeper',
        })
        expect(
            resolveAuditActor({ orgId: depot, actorUserId: 'erased:6f1c2a90-0000-4000-8000-000000000000' }, actors),
        ).toEqual({ kind: 'erased', pseudonym: 'erased:6f1c2a90-0000-4000-8000-000000000000' })
        // Another team's rows name nobody from it.
        expect(resolveAuditActor({ orgId: annex, actorUserId: 'fixture-gone' }, actors)).toMatchObject({ label: null })
    })

    it('names a former member with their address when they gave no name', async () => {
        const { loadAuditActors } = await import('./audit-actors')
        await recorded('fixture-gone', 'x', depot, simulatedProviderOrgId('depot'))
        await db.getDb().updateTable('people_directory').set({ name: null }).execute()
        const actors = await loadAuditActors({ db, auth: auth([]) }, MEMBER, { ids: ['fixture-gone'] })
        expect(resolveAuditActor({ orgId: depot, actorUserId: 'fixture-gone' }, actors)).toMatchObject({
            label: 'fixture-gone@example.test',
        })
    })

    it('takes a computed flag: false is no flag, with or without ids', async () => {
        const { loadAuditActors } = await import('./audit-actors')
        const isAppAdmin = false as boolean
        const actors = await loadAuditActors({ db, auth: auth() }, MEMBER, { authorizedByApp: isAppAdmin })
        expect(resolveAuditActor({ orgId: depot, actorUserId: 'fixture-lead' }, actors)).toMatchObject({
            label: 'Ada Keeper',
        })
    })

    it('takes appPeople and authorizedByApp only with ids', async () => {
        const { loadAuditActors } = await import('./audit-actors')
        await expect(loadAuditActors({ db, auth: auth() }, MEMBER, { authorizedByApp: true })).rejects.toThrow(
            /only for the ids given/,
        )
        await expect(loadAuditActors({ db, auth: auth() }, MEMBER, { appPeople: appPeople({}) })).rejects.toThrow(
            /only for the ids given/,
        )
    })

    it('under a fixed org source, names the app’s people for its own admin with role none (#469)', async () => {
        fixedSource('none')
        const { loadAuditActors } = await import('./audit-actors')
        const admin = { ...MEMBER, id: 'fixture-app-admin', role: 'none' as const, restricted: true }
        const actors = await loadAuditActors({ db, auth: auth([]) }, admin, {
            ids: ['fixture-granted'],
            appPeople: appPeople({ 'fixture-granted': 'Granted By The App' }),
            authorizedByApp: true,
        })
        expect(resolveAuditActor({ orgId: depot, actorUserId: 'fixture-granted' }, actors)).toMatchObject({
            label: 'Granted By The App',
        })
    })
})

describe('chainDirectories', () => {
    it('asks each reader only about what the ones before left unnamed, and keeps only what was asked', async () => {
        const scope = { tenantId: 't', orgId: 'o', providerOrgId: null }
        const first: PeopleDirectoryReader = {
            lookup: vi.fn(
                async () =>
                    new Map<string, DirectoryEntry>([
                        ['a', { id: 'a', name: 'A', email: null }],
                        ['b', { id: 'b', name: ' ', email: null }],
                    ]),
            ),
        }
        const second: PeopleDirectoryReader = {
            lookup: vi.fn(
                async () =>
                    new Map<string, DirectoryEntry>([
                        ['b', { id: 'b', name: null, email: 'b@example.test' }],
                        ['z', { id: 'z', name: 'Not Asked', email: null }],
                    ]),
            ),
        }
        const found = await chainDirectories(first, second).lookup(scope, ['a', 'b', 'b'])
        expect([...found.values()]).toEqual([
            { id: 'a', name: 'A', email: null },
            { id: 'b', name: null, email: 'b@example.test' },
        ])
        expect(vi.mocked(second.lookup).mock.calls[0]![1]).toEqual(['b'])
        // Only what an entry is: a reader handing back whole rows of its own passes on nothing else.
        const leaky: PeopleDirectoryReader = {
            lookup: async () =>
                new Map([['a', { id: 'a', name: 'A', email: null, phone: '555-0100' } as DirectoryEntry]]),
        }
        expect([...(await chainDirectories(leaky).lookup(scope, ['a'])).values()]).toEqual([
            { id: 'a', name: 'A', email: null },
        ])
    })
})
