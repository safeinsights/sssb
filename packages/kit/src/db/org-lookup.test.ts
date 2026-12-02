import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { orgIdentityForId, orgIdentityForSlug, orgIdForSlug, orgNameForSlugs } from './org-lookup'
import { tenantIdForSlug } from './tenant-lookup'

// Fixture seed (SSSB's own seam): `depot` is an org of tenant `harbor`; `wharf` belongs to `lakeside`.
const tmp = makeTestTmpDir('app-org-lookup-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

describe('orgIdentityForSlug', () => {
    test("returns one row's id and slug together, the pair abilityActorFromCredential takes", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const depot = await orgIdentityForSlug(fakeDb, harbor, 'depot')
        expect(depot).toEqual({ id: await orgIdForSlug(fakeDb, harbor, 'depot'), slug: 'depot' })
    })

    test("is null for another tenant's org, and for a slug no org has", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        expect(await orgIdentityForSlug(fakeDb, harbor, 'wharf')).toBeNull()
        expect(await orgIdentityForSlug(fakeDb, harbor, 'no-such-org')).toBeNull()
    })
})

describe('orgIdentityForId', () => {
    test("returns the row's id and slug for an org of the tenant, and null for another tenant's org", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const lakeside = (await tenantIdForSlug(fakeDb, 'lakeside'))!
        const depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
        const wharf = (await orgIdForSlug(fakeDb, lakeside, 'wharf'))!
        expect(await orgIdentityForId(fakeDb, harbor, depot)).toEqual({ id: depot, slug: 'depot' })
        expect(await orgIdentityForId(fakeDb, harbor, wharf)).toBeNull()
    })
})

describe('orgNameForSlugs', () => {
    test("returns the org row's name, within the named tenant only", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        expect(await orgNameForSlugs(fakeDb, 'harbor', 'depot')).toBe('Harbor Depot')
        expect(await orgNameForSlugs(fakeDb, 'lakeside', 'depot')).toBeNull()
        expect(await orgNameForSlugs(fakeDb, 'harbor', 'no-such-org')).toBeNull()
    })
})
