// @vitest-environment node
import { createRequire } from 'node:module'
import { people } from '@app/seed'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'

/**
 * What the ticket queue costs in database calls before its own read (safeinsights/sssb#1232), over the simulated world
 * and its real registry, with only the cookie jar replaced: one, the auth port's read of the session's team, which
 * `sessionOrgOf` answers the team's and the tenant's ids from. The starter's items list reads its team the same way; its
 * own count is not kept there, since loading the registry under Vitest takes a path into this repository.
 */
const tmp = makeTestTmpDir('app-ticket-lookups-')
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
// The registry is a server-only module. The marker package is the kit's dependency, so it is named by the kit's path to it.
const fromKit = createRequire(new URL('../../../../../packages/kit/package.json', import.meta.url))
vi.doMock(fromKit.resolve('server-only'), () => ({}))

beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    await fakeDb.ready()
}, 120_000)

test('a list makes one lookup before its read', async () => {
    const { devSignIn } = await import('@sssb/kit/adapters/fake/auth')
    const { db } = await import('@sssb/kit/adapters/index')
    const { GET } = await import('@/app/api/tickets/route')
    const list = () => GET(new Request('http://localhost/api/tickets'))
    await devSignIn(people[0]!.id)
    // A session's first request also records it (the people directory, the audit trail).
    expect((await list()).status).toBe(200)

    const calls: string[] = []
    const { getDb, withTenant } = db
    // Every call outside a transaction goes through `getDb()`, once each.
    vi.spyOn(db, 'getDb').mockImplementation(() => {
        calls.push('lookup')
        return getDb.call(db)
    })
    vi.spyOn(db, 'withTenant').mockImplementation((tenantId, work) => {
        calls.push('read')
        return withTenant.call(db, tenantId, work) as ReturnType<typeof work>
    })
    expect((await list()).status).toBe(200)
    expect(calls).toEqual(['lookup', 'read'])
})
