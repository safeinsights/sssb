import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { abilityActorFromUser } from '../authz/authorize'
import type { AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { ForbiddenError } from '../ports/errors'
import { forgetSessionOrgFacts } from '../testing/session-org'
import { orgIdForSlug } from './org-lookup'
import { setOrgName } from './org-name'
import { isSessionOrg, noteOrgWrite, noteTenantRow } from './session-org'
import { setOrgTimeZone } from './org-time-zone'
import { sessionOrgOf, sessionTenantOf } from './session-scope'
import { tenantIdForSlug } from './tenant-lookup'

/**
 * The session's team and tenant answered from the row the auth port read (safeinsights/sssb#1232), over the simulated
 * world and its configured auth port: `fixture-hand` acts in `depot` of tenant `harbor`. A call to the database outside
 * a transaction goes through `getDb()`, once each, so counting those counts the reads.
 */
const tmp = makeTestTmpDir('app-session-scope-')
let db: DbPort
let harbor = ''
let depot = ''
// The first read migrates and seeds the world, which a loaded run takes longer over than a test may.
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    db = (await import('../adapters/fake/db')).fakeDb
    harbor = (await tenantIdForSlug(db, 'harbor'))!
    depot = (await orgIdForSlug(db, harbor, 'depot'))!
}, 120_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

/** One request's `auth.requireUser()`, for the person signed in. */
async function requireUser(): Promise<AuthUser> {
    return (await import('../adapters/fake/simulated-auth')).simulatedAuth().requireUser()
}

async function signIn(personId: string): Promise<void> {
    cookieStore.clear()
    await (await import('../adapters/fake/auth')).devSignIn(personId)
}

/** What `work` answers, and how many reads it made outside a transaction. */
async function counted<T>(work: () => Promise<T>): Promise<{ answer: T; reads: number }> {
    const spy = vi.spyOn(db, 'getDb')
    try {
        const answer = await work()
        return { answer, reads: spy.mock.calls.length }
    } finally {
        spy.mockRestore()
    }
}

/** An operator's write, as the owner: nothing of the kit's, so nothing the kit can know of. */
const setSlug = (id: string, slug: string) =>
    db.getDb().updateTable('organizations').set({ slug }).where('id', '=', id).execute()

beforeEach(() => signIn('fixture-hand'))

describe('sessionOrgOf and sessionTenantOf, for the user the auth port returned', () => {
    test('answer what the lookups would, with no read', async () => {
        const user = await requireUser()
        const org = await counted(() => sessionOrgOf(db, user))
        expect(org).toEqual({ answer: { id: depot, slug: 'depot', tenantId: harbor }, reads: 0 })
        expect(await counted(() => sessionTenantOf(db, user))).toEqual({ answer: harbor, reads: 0 })
    })

    test('answer an org authorize accepts on a fresh instance: the binding read noted it', async () => {
        forgetSessionOrgFacts()
        const user = await requireUser()
        const org = (await sessionOrgOf(db, user))!
        expect(abilityActorFromUser(user, org.id).activeOrgId).toBe(depot)
    })

    test('two interleaved requests are each answered from their own row', async () => {
        const hand = await requireUser()
        await signIn('fixture-steward')
        const other = await requireUser()
        const [first, second] = [await sessionOrgOf(db, hand), await sessionOrgOf(db, other)]
        expect(first).toMatchObject({ id: depot, slug: hand.orgSlug })
        expect(second).toMatchObject({ slug: other.orgSlug })
        expect(second!.id).not.toBe(first!.id)
        // The same person's two requests are two objects, so what one is told says nothing of the other.
        await signIn('fixture-hand')
        const again = await requireUser()
        expect(again).not.toBe(hand)
    })
})

describe('sessionOrgOf reads again when the kept row is not the answer', () => {
    test('for a copy of the user, which no row is kept for', async () => {
        const user = { ...(await requireUser()) }
        expect(await counted(() => sessionOrgOf(db, user))).toEqual({
            answer: { id: depot, slug: 'depot', tenantId: harbor },
            reads: 1,
        })
        expect((await counted(() => sessionTenantOf(db, user))).reads).toBe(1)
    })

    test('for a team the user object names now that is not the one its row was read for', async () => {
        const user = await requireUser()
        user.orgSlug = 'annex'
        const annex = await counted(() => sessionOrgOf(db, user))
        expect(annex.reads).toBe(1)
        expect(annex.answer).toEqual({ id: await orgIdForSlug(db, harbor, 'annex'), slug: 'annex', tenantId: harbor })
    })

    test('for a tenant the user object names now that is not the one its row was read for', async () => {
        const user = await requireUser()
        user.tenantSlug = 'lakeside'
        const lakeside = await counted(() => sessionTenantOf(db, user))
        expect(lakeside).toEqual({ answer: await tenantIdForSlug(db, 'lakeside'), reads: 1 })
        expect(await sessionOrgOf(db, user)).toBeNull()
    })

    test('from another database than the one its row was read from', async () => {
        const user = await requireUser()
        const other: DbPort = { ...db }
        const spy = vi.spyOn(other, 'getDb')
        await sessionOrgOf(other, user)
        expect(spy).toHaveBeenCalledTimes(1)
    })

    test('after the kit writes an org row', async () => {
        const user = await requireUser()
        await setOrgName(db, { tenantId: harbor, orgId: depot, name: 'Harbor Depot', actorUserId: user.id })
        expect((await counted(() => sessionOrgOf(db, user))).reads).toBe(1)

        const next = await requireUser()
        expect((await counted(() => sessionOrgOf(db, next))).reads).toBe(0)
        await setOrgTimeZone(db, { tenantId: harbor, orgId: depot, timeZone: null, actorUserId: user.id })
        expect((await counted(() => sessionOrgOf(db, next))).reads).toBe(1)
    })

    test('after a kit write that landed while the binding read was under way', async () => {
        const { orgRowsOf } = await import('../adapters/org-rows')
        const rows = orgRowsOf(db)
        const reading = rows.bindings(['depot'], 'harbor')
        noteOrgWrite()
        const [row] = await reading
        const user = { ...(await requireUser()) }
        rows.accepted!(user, row!)
        expect((await counted(() => sessionOrgOf(db, user))).reads).toBe(1)
    })

    test("and a team with no row is null, and its last id stops counting as the session's", async () => {
        const user = { ...(await requireUser()), orgSlug: 'annex' }
        const annex = (await orgIdForSlug(db, harbor, 'annex'))!
        expect(isSessionOrg(user, annex)).toBe(true)
        await setSlug(annex, 'annex-moved')
        try {
            expect(await sessionOrgOf(db, user)).toBeNull()
            expect(isSessionOrg(user, annex)).toBe(false)
        } finally {
            await setSlug(annex, 'annex')
        }
    })
})

test('a person in no team has no org, and no read is made for one; their tenant is read', async () => {
    const user = { ...(await requireUser()), orgSlug: '', role: 'none' as const }
    expect(await counted(() => sessionOrgOf(db, user))).toEqual({ answer: null, reads: 0 })
    expect(await counted(() => sessionTenantOf(db, user))).toEqual({ answer: harbor, reads: 1 })
})

describe('a tenant whose slug names no row any more (safeinsights/sssb#1331)', () => {
    /** An operator's write, as `setSlug` is. */
    const setTenantSlug = (id: string, slug: string) =>
        db.getDb().updateTable('tenants').set({ slug }).where('id', '=', id).execute()

    test("no team of its counts as the session's once a lookup has found no tenant, until one finds it again", async () => {
        const user = await requireUser()
        expect(abilityActorFromUser(user, depot).activeOrgId).toBe(depot)
        await setTenantSlug(harbor, 'harbor-was')
        try {
            // A route that asks for the team, and one that asks for the tenant alone, each drop it.
            for (const lookUp of [() => sessionOrgOf(db, { ...user }), () => sessionTenantOf(db, { ...user })]) {
                noteTenantRow({ id: harbor, slug: 'harbor' })
                expect(isSessionOrg(user, depot)).toBe(true)
                expect(await lookUp()).toBeNull()
                expect(() => abilityActorFromUser(user, depot)).toThrow(ForbiddenError)
            }
        } finally {
            await setTenantSlug(harbor, 'harbor')
        }
        // As a fixed org source's route reads it, and as the auth port does.
        expect((await sessionOrgOf(db, { ...user }))!.id).toBe(depot)
        expect(abilityActorFromUser(user, depot).activeOrgId).toBe(depot)
    })

    test('a session whose tenant has its row is refused by no lookup of another slug, however its team was read', async () => {
        forgetSessionOrgFacts()
        // The auth port reads the team itself, and a copy of the user is read as a fixed org source's is.
        const byPort = await requireUser()
        for (const user of [byPort, { ...byPort }]) {
            const org = (await sessionOrgOf(db, user))!
            expect(await tenantIdForSlug(db, 'no-such-tenant')).toBeNull()
            expect(await tenantIdForSlug(db, '')).toBeNull()
            expect(abilityActorFromUser(user, org.id).activeOrgId).toBe(depot)
        }
    })
})

describe('an org renamed between the binding read and authorize, in one request', () => {
    test('never carries the role to the org that took the slug', async () => {
        const annex = (await orgIdForSlug(db, harbor, 'annex'))!
        const user = await requireUser()
        await setSlug(depot, 'depot-before')
        await setSlug(annex, 'depot')
        try {
            // The person's own team still, whose role the session carries, not the one its slug names now.
            const org = (await sessionOrgOf(db, user))!
            expect(org.id).toBe(depot)
            expect(abilityActorFromUser(user, org.id).activeOrgId).toBe(depot)
            // Once any request reads the slug again, the id no longer counts as the session's: refused, not moved.
            expect(await orgIdForSlug(db, harbor, 'depot')).toBe(annex)
            expect((await sessionOrgOf(db, user))!.id).toBe(depot)
            expect(() => abilityActorFromUser(user, org.id)).toThrow(ForbiddenError)
        } finally {
            await setSlug(annex, 'annex')
            await setSlug(depot, 'depot')
            await orgIdForSlug(db, harbor, 'depot')
            await orgIdForSlug(db, harbor, 'annex')
        }
    })
})

test('every module of the kit that writes an org or a tenant row drops the kept rows', () => {
    const src = path.resolve(__dirname, '..')
    const writes = /(?:insertInto|updateTable|deleteFrom|replaceInto|mergeInto)\(\s*['"](?:organizations|tenants)['"]/
    const writers = readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
        // Proofs and the contract runners write rows of their own, in a database no session reads; migrations run before one does.
        .filter((file) => !/(?:-proofs|rls-proof-runner|owner-pass)\.ts$/.test(file) && !file.includes('migrations'))
        .filter((file) => writes.test(readFileSync(path.join(src, file), 'utf8')))
    expect(writers.map((file) => file.split(path.sep).join('/')).sort()).toEqual([
        'db/org-name.ts',
        'db/org-time-zone.ts',
        'db/seed.ts',
        'db/single-tenancy.ts',
    ])
    // Called or handed to a `finally`, not only imported.
    const drops = /\.finally\(noteOrgWrite\)|noteOrgWrite\(\)/
    for (const file of writers) expect(readFileSync(path.join(src, file), 'utf8'), file).toMatch(drops)
})

// LAST in the file: the world it leaves is another one, whose rows have other ids.
test("a world reset during a request is answered from the new world, never with the old one's ids", async () => {
    const user = await requireUser()
    expect((await counted(() => sessionOrgOf(db, user))).reads).toBe(0)
    // Asked while the reset runs: it answers once the new world is open, migrated and seeded, never from the old one.
    const resetting = (await import('../adapters/fake/simulator-admin')).resetWorld()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const org = (await sessionOrgOf(db, user))!
    await resetting
    expect(org.id).not.toBe(depot)
    expect(org.id).toBe(await orgIdForSlug(db, org.tenantId, 'depot'))
    expect(org.tenantId).toBe(await tenantIdForSlug(db, 'harbor'))
})
