import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import ActivityPage from './page'

// Who may open the team's activity, and what the page hands the glue. The real authorize runs (pure abilities, the
// showcase's seam); only the adapters are faked.
const h = vi.hoisted(() => ({ getCurrentUser: vi.fn(), redirect: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { getCurrentUser: h.getCurrentUser, signInPath: () => '/signin' },
}))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        h.redirect(to)
        throw new Error('NEXT_REDIRECT')
    },
}))
vi.mock('next-intl/server', () => ({ setRequestLocale: () => {} }))
vi.mock('./activity-glue', () => ({ ActivityGlue: () => null }))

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

const open = (searchParams: Record<string, string> = {}) =>
    ActivityPage({ params: Promise.resolve({ locale: 'en' }), searchParams: Promise.resolve(searchParams) })

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.getCurrentUser.mockResolvedValue(user())
})

describe('the team activity page', () => {
    test("opens for the team's admins and staff, with the URL's filters", async () => {
        for (const role of ['admin', 'staff'] as const) {
            h.getCurrentUser.mockResolvedValue(user({ role }))
            const element = await open({ group: 'tickets', q: 'crane' })
            expect(element.props).toEqual({ query: { group: 'tickets', q: 'crane' } })
        }
        expect(h.redirect).not.toHaveBeenCalled()
    })

    test('sends a member, a restricted person and a person without standing back to the team page', async () => {
        for (const role of ['member', 'guest', 'restricted', 'none'] as const) {
            h.redirect.mockReset()
            h.getCurrentUser.mockResolvedValue(user({ role, restricted: role === 'restricted' || role === 'none' }))
            await expect(open()).rejects.toThrow('NEXT_REDIRECT')
            expect(h.redirect).toHaveBeenCalledWith('/en/org')
        }
    })

    test('sends a signed-out person to sign in', async () => {
        h.getCurrentUser.mockResolvedValue(null)
        await expect(open()).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenCalledWith('/en/signin')
    })

    test('replaces a URL it cannot read with the plain one', async () => {
        await expect(open({ actor: 'erased:abc' })).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenCalledWith('/en/org/activity')
    })
})
