import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { orgBySlugs } from './org-by-slugs'
import { orgIdForSlug } from './org-lookup'
import { forgetNotedRows, isSessionOrg } from './session-org'
import { sessionOrgOf } from './session-scope'
import { tenantIdForSlug } from './tenant-lookup'

/**
 * WHAT THE JOINED READ NOTES FOR `authorize` (safeinsights/sssb#1313), against what the two lookups it stands for note:
 * the same facts, in the same order, and the same answer, on each path a session can take. The noting functions are the
 * real ones, with what each is told kept.
 */
const noted: string[] = []
vi.mock('./session-org', async (importOriginal) => {
    const real = await importOriginal<typeof import('./session-org')>()
    return {
        ...real,
        noteTenantRow: (row: Parameters<typeof real.noteTenantRow>[0]) => {
            noted.push(`tenant ${row.slug} is ${row.id}`)
            real.noteTenantRow(row)
        },
        noteOrgRow: (row: Parameters<typeof real.noteOrgRow>[0]) => {
            noted.push(`org ${row.slug} of ${row.tenantId} is ${row.id}`)
            real.noteOrgRow(row)
        },
        noteNoOrgForSlug: (tenantId: string, slug: string) => {
            noted.push(`no org ${slug} in ${tenantId}`)
            real.noteNoOrgForSlug(tenantId, slug)
        },
        noteNoTenantForSlug: (slug: string) => {
            noted.push(`no tenant ${slug}`)
            real.noteNoTenantForSlug(slug)
        },
    }
})

const tmp = makeTestTmpDir('app-org-by-slugs-')
let db: DbPort
let harbor = ''
let depot = ''
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    db = (await import('../adapters/fake/db')).fakeDb
    harbor = (await tenantIdForSlug(db, 'harbor'))!
    depot = (await orgIdForSlug(db, harbor, 'depot'))!
    const lakeside = (await tenantIdForSlug(db, 'lakeside'))!
    // Under the slug of harbor's `depot`: a slug names one team within a tenant alone.
    await db
        .getDb()
        .insertInto('organizations')
        .values({ tenant_id: lakeside, slug: 'depot', name: 'Lakeside Depot' })
        .execute()
}, 120_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
beforeEach(() => {
    forgetNotedRows()
    noted.length = 0
})

/** The two lookups, one after the other: what the joined read stands for. */
async function twoLookups(tenantSlug: string, orgSlug: string) {
    const tenantId = await tenantIdForSlug(db, tenantSlug)
    const id = tenantId === null ? null : await orgIdForSlug(db, tenantId, orgSlug)
    return tenantId === null || id === null ? null : { id, slug: orgSlug, tenantId }
}

/** What `work` answers, what it noted, in order, and the reads it made. */
async function observed<T>(work: () => Promise<T>) {
    noted.length = 0
    const spy = vi.spyOn(db, 'getDb')
    try {
        const answer = await work()
        return { answer, facts: [...noted], reads: spy.mock.calls.length }
    } finally {
        spy.mockRestore()
    }
}

const person = (tenantSlug: string, orgSlug: string) => ({ id: 'fixture-hand', tenantSlug, orgSlug }) as AuthUser

describe('sessionOrgOf, where no row was kept, answers and notes what the two lookups do', () => {
    test.each([
        { path: 'the tenant and its team', tenantSlug: 'harbor', orgSlug: 'depot', reads: 1, facts: 2 },
        { path: 'a team two tenants name alike', tenantSlug: 'lakeside', orgSlug: 'depot', reads: 1, facts: 2 },
        { path: "a team only another tenant's", tenantSlug: 'harbor', orgSlug: 'wharf', reads: 3, facts: 2 },
        { path: 'a tenant with no such team', tenantSlug: 'harbor', orgSlug: 'no-such-org', reads: 3, facts: 2 },
        { path: 'no tenant at all', tenantSlug: 'no-such-tenant', orgSlug: 'depot', reads: 2, facts: 1 },
        { path: 'a person in no tenant', tenantSlug: '', orgSlug: 'depot', reads: 2, facts: 1 },
    ])('$path', async ({ tenantSlug, orgSlug, reads, facts }) => {
        const before = await observed(() => twoLookups(tenantSlug, orgSlug))
        const after = await observed(() => sessionOrgOf(db, person(tenantSlug, orgSlug)))
        expect(before.facts).toHaveLength(facts)
        expect(after).toEqual({ answer: before.answer, facts: before.facts, reads })
    })

    test('a person in no team: nothing is read or noted', async () => {
        const { answer, facts, reads } = await observed(() => sessionOrgOf(db, person('harbor', '')))
        expect({ answer, facts, reads }).toEqual({ answer: null, facts: [], reads: 0 })
    })
})

test('a team that lost its slug stops counting, and one that took the slug counts in its place', async () => {
    const user = person('harbor', 'depot')
    const rename = (id: string, slug: string) =>
        db.getDb().updateTable('organizations').set({ slug }).where('id', '=', id).execute()
    const annex = (await orgIdForSlug(db, harbor, 'annex'))!
    await sessionOrgOf(db, user)
    expect(isSessionOrg(user, depot)).toBe(true)
    await rename(depot, 'depot-was')
    try {
        expect(await sessionOrgOf(db, user)).toBeNull()
        expect(isSessionOrg(user, depot)).toBe(false)
        await rename(annex, 'depot')
        expect((await sessionOrgOf(db, user))!.id).toBe(annex)
        expect([depot, annex].map((id) => isSessionOrg(user, id))).toEqual([false, true])
    } finally {
        await rename(annex, 'annex')
        await rename(depot, 'depot')
    }
})

test('a team that gets its row after the joined read found none is answered, and noted, from that row', async () => {
    const user = person('harbor', 'late')
    // Each read waits for the database first: the joined read, then the lookup of the tenant, before which the row lands.
    let waits = 0
    const landing: DbPort = {
        ...db,
        async ready() {
            waits += 1
            if (waits === 2)
                await db
                    .getDb()
                    .insertInto('organizations')
                    .values({ tenant_id: harbor, slug: 'late', name: 'Late' })
                    .execute()
        },
    }
    const org = (await sessionOrgOf(landing, user))!
    expect(waits).toBe(3)
    expect(org).toEqual({ id: await orgIdForSlug(db, harbor, 'late'), slug: 'late', tenantId: harbor })
    expect(isSessionOrg(user, org.id)).toBe(true)
})

test('a user with no tenant slug is never answered with a team of the same slug in some tenant', async () => {
    expect(await orgBySlugs(db, undefined as never, 'depot')).toBeNull()
})
