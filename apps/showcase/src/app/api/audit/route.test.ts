import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { GET } from './route'

// The route's own part: who it lets through, what it reads from the request, and how it answers. The real authorize and
// the real query parser run; `loadAuditPage`, whose page is the kit's to prove, is faked.
const h = vi.hoisted(() => ({ requireUser: vi.fn(), loadAuditPage: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({ auth: { requireUser: h.requireUser }, db: {} }))
vi.mock('next-intl/server', () => ({ getTranslations: async () => () => '' }))
vi.mock('@sssb/kit/server-lib/audit-list', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadAuditPage: h.loadAuditPage,
}))

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'person-admin',
        name: 'Dana Okoye',
        email: 'dana.okoye@example.test',
        emailVerified: true,
        role: 'admin',
        locale: 'en',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        restricted: false,
        ...overrides,
    }
}

const get = (search = '') => GET(new Request(`http://localhost/api/audit${search}`))

beforeEach(() => {
    h.requireUser.mockReset().mockResolvedValue(user())
    h.loadAuditPage.mockReset().mockResolvedValue({ items: [], nextCursor: null, groups: [] })
})

describe('GET /api/audit', () => {
    test("200: the team's page, with the URL's filters, the reader's zone and the desk's hooks", async () => {
        const response = await get('?group=tickets&q=crane&tz=Asia%2FTokyo&limit=500')
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ items: [], nextCursor: null, groups: [] })
        const [, reader, request, parts] = h.loadAuditPage.mock.calls[0]!
        expect(reader).toMatchObject({ id: 'person-admin', orgSlug: 'frontline' })
        expect(request).toMatchObject({
            query: { group: 'tickets', q: 'crane' },
            after: null,
            limit: 100,
            timeZone: 'Asia/Tokyo',
            locale: 'en',
        })
        expect(Object.keys(parts.details)).toEqual(['ticket.created', 'ticket.updated', 'ticket.assigned'])
        expect(typeof parts.subjectSearch).toBe('function')
    })

    test('reads an absent zone as UTC, and an absent limit as the list’s page size', async () => {
        await get()
        expect(h.loadAuditPage.mock.calls[0]![2]).toMatchObject({ timeZone: 'UTC', limit: 50 })
    })

    test('403 for a member, before anything is read', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'member' }))
        expect((await get()).status).toBe(403)
        expect(h.loadAuditPage).not.toHaveBeenCalled()
    })

    test('400 for a cursor it cannot read, and a query of the wrong shape, naming the field', async () => {
        expect((await get('?cursor=not-a-cursor')).status).toBe(400)
        const response = await get('?actor=erased%3Aabc')
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-query', field: 'actor' })
        expect(h.loadAuditPage).not.toHaveBeenCalled()
    })

    test('400 for a query the reader may not ask, as the kit judges it', async () => {
        const { AuditListQueryError } = await import('@sssb/kit/server-lib/audit-list')
        h.loadAuditPage.mockRejectedValue(new AuditListQueryError('group'))
        const response = await get('?group=nope')
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-query', field: 'group' })
    })
})
