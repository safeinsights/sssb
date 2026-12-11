// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DirectoryScope } from '../core/people-directory'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { peopleSightings } from './simulator-sightings'

// Which teams the Simulator's People tab asks the directory about, against the fixture's world.
const tmp = makeTestTmpDir('app-simulator-sightings-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const PEOPLE = [
    { id: 'fixture-lead', tenantSlug: 'harbor' },
    { id: 'fixture-limited', tenantSlug: 'lakeside' },
]
const AT = new Date('2026-12-10T12:00:00.000Z')

/** A strategy that has seen everyone it is asked about, and keeps what it was asked. */
function recorder() {
    const asked: { scope: DirectoryScope; ids: readonly string[] }[] = []
    return {
        asked,
        lastSeen: vi.fn(async (scope: DirectoryScope, ids: readonly string[]) => {
            asked.push({ scope, ids })
            return new Map(ids.map((id) => [id, AT]))
        }),
    }
}

async function world() {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    return fakeDb
}

describe('peopleSightings', () => {
    it("asks each team of a tenant about that tenant's people alone, under the team's binding", async () => {
        const directory = recorder()
        const found = await peopleSightings(await world(), directory, { kind: 'provider' }, PEOPLE)
        expect(directory.asked.map((call) => call.ids)).toEqual([
            ['fixture-lead'],
            ['fixture-lead'],
            ['fixture-lead'],
            ['fixture-limited'],
        ])
        expect(directory.asked.every((call) => call.scope.providerOrgId !== null)).toBe(true)
        expect(found.get('fixture-lead')?.map((s) => s.orgSlug)).toEqual(['annex', 'depot', 'steward'])
        expect(found.get('fixture-limited')).toEqual([{ orgSlug: 'wharf', at: AT.toISOString() }])
    })

    it('asks the home team alone under a fixed org source, under no binding', async () => {
        const directory = recorder()
        const source = { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' } as const
        const found = await peopleSightings(await world(), directory, source, PEOPLE)
        expect(directory.asked).toEqual([
            { scope: expect.objectContaining({ providerOrgId: null }), ids: ['fixture-lead'] },
        ])
        expect([...found.keys()]).toEqual(['fixture-lead'])
    })

    it("never asks an unbound team under the provider's organizations", async () => {
        const db = await world()
        await db
            .getDb()
            .updateTable('organizations')
            .set({ provider_org_id: null })
            .where('slug', '=', 'annex')
            .execute()
        const found = await peopleSightings(db, recorder(), { kind: 'provider' }, PEOPLE)
        expect(found.get('fixture-lead')?.map((s) => s.orgSlug)).toEqual(['depot', 'steward'])
    })

    it('says nothing with the directory off', async () => {
        const { noDirectory } = await import('../adapters/people-directory')
        const found = await peopleSightings(await world(), noDirectory, { kind: 'provider' }, PEOPLE)
        expect(found.size).toBe(0)
    })
})
