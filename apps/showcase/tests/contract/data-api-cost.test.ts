import type { AuthUser } from '@sssb/kit/ports/auth'
import { emulatedDataApi } from '@sssb/kit/testing/contract'
import { portFor } from '@sssb/tools/ports'
import { beforeAll, expect, test, vi } from 'vitest'

/**
 * What the ticket queue costs on the RDS Data API, where every statement, begin and commit is an HTTPS call: the
 * worked example of `emulatedDataApi`, on a route handler as it is. The kit's own budgets, for more kinds of request,
 * are `packages/kit/src/adapters/real/data-api-budget.contract.test.ts`.
 */
const dataApi = emulatedDataApi({ port: portFor('contractPg') })

const user: AuthUser = {
    id: 'user-ada',
    name: 'Dana Okoye',
    email: 'dana.okoye@example.test',
    emailVerified: true,
    role: 'member',
    locale: 'en',
    tenantSlug: 'northwind',
    orgSlug: 'platform',
    restricted: false,
}

vi.mock('@sssb/kit/adapters/index', () => ({ db: dataApi.db, auth: { requireUser: async () => user } }))

beforeAll(async () => {
    const db = dataApi.db.getDb()
    const tenant = await db
        .insertInto('tenants')
        .values({ slug: user.tenantSlug, name: 'Northwind' })
        .returning('id')
        .executeTakeFirstOrThrow()
    await db
        .insertInto('organizations')
        .values({ tenant_id: tenant.id, slug: user.orgSlug, name: 'Platform' })
        .execute()
})

test('the queue, on a server that has just started and again', async () => {
    const { GET } = await import('../../src/app/api/tickets/route')
    const list = () => GET(new Request('http://localhost/api/tickets'))
    const cold = await dataApi.measure(list, { cold: true })
    const warm = await dataApi.measure(list)
    expect([cold.result.status, warm.result.status]).toEqual([200, 200])
    // This stand-in for the auth port reads no team row, so the route reads the tenant and the team itself, in one call
    // a session's own user object saves it. The page is a read-only read, which takes no transaction.
    const kinds = { begin: 0, scope: 0, commit: 0, rollback: 0, work: 2 }
    expect(warm.cost, warm.statements.join('\n')).toEqual({
        calls: 2,
        mostOpen: 1,
        chain: 2,
        byKind: { ...kinds, describe: 0 },
    })
    expect(cold.cost, cold.statements.join('\n')).toEqual({
        calls: 3,
        mostOpen: 1,
        chain: 3,
        byKind: { ...kinds, describe: 1 },
    })
})
