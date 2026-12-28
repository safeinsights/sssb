import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { GET, PUT } from './route'

// Real authorize (pure abilities) runs; the adapters, lookups and the org's zone are faked.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    orgTimeZone: vi.fn(),
    setOrgTimeZone: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({ auth: { requireUser: h.requireUser }, db: {} }))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug, orgBindingsForSlugs: async () => [] }))
vi.mock('@sssb/kit/db/org-time-zone', () => ({ orgTimeZone: h.orgTimeZone, setOrgTimeZone: h.setOrgTimeZone }))

const ADMIN: AuthUser = {
    id: 'user-ada',
    name: 'Dana Okoye',
    email: 'dana.okoye@example.test',
    emailVerified: true,
    role: 'admin',
    locale: 'en',
    tenantSlug: 'northwind',
    orgSlug: 'frontline',
    restricted: false,
}
const MEMBER: AuthUser = { ...ADMIN, id: 'user-sam', role: 'member' }

function put(body: unknown): Promise<Response> {
    return PUT(
        new Request('http://localhost/api/org/time-zone', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
    )
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(ADMIN)
    h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
    h.orgIdForSlug.mockResolvedValue('org-frontline')
    h.orgTimeZone.mockResolvedValue('America/Chicago')
    h.setOrgTimeZone.mockImplementation(async (_db, input: { timeZone: string | null }) => ({
        timeZone: input.timeZone,
    }))
})

describe('GET /api/org/time-zone', () => {
    test("answers the active org's zone to a member of it", async () => {
        h.requireUser.mockResolvedValue(MEMBER)
        const response = await GET(new Request('http://localhost/api/org/time-zone'))
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ timeZone: 'America/Chicago' })
        expect(h.orgTimeZone).toHaveBeenCalledWith({}, 'tenant-northwind', 'org-frontline')
    })

    test('refuses a person with no standing in the org', async () => {
        h.requireUser.mockResolvedValue({ ...MEMBER, role: 'none', orgSlug: '' })
        expect((await GET(new Request('http://localhost/api/org/time-zone'))).status).toBe(403)
        expect(h.orgTimeZone).not.toHaveBeenCalled()
    })
})

describe('PUT /api/org/time-zone', () => {
    test("sets the active org's zone for its admin, as that admin", async () => {
        const response = await put({ timeZone: 'Asia/Tokyo' })
        expect(response.status).toBe(200)
        expect(h.setOrgTimeZone).toHaveBeenCalledWith(
            {},
            { tenantId: 'tenant-northwind', orgId: 'org-frontline', timeZone: 'Asia/Tokyo', actorUserId: 'user-ada' },
        )
    })

    test.each([null, ''])('clears it with %j', async (timeZone) => {
        expect((await put({ timeZone })).status).toBe(200)
        expect(h.setOrgTimeZone).toHaveBeenCalledWith({}, expect.objectContaining({ timeZone: null }))
    })

    test.each(['Mars/Olympus', '+05:00', 'browser', 42, undefined])('400 for %j, writing nothing', async (timeZone) => {
        const response = await put({ timeZone })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-time-zone' })
        expect(h.setOrgTimeZone).not.toHaveBeenCalled()
    })

    test('403 to a member who is not an admin, before the body is read', async () => {
        h.requireUser.mockResolvedValue(MEMBER)
        expect((await put({ timeZone: 'Asia/Tokyo' })).status).toBe(403)
        expect(h.setOrgTimeZone).not.toHaveBeenCalled()
    })
})
