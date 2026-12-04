import { beforeEach, describe, expect, test, vi } from 'vitest'
import SecurityPage from './page'
import { SecurityGlue } from './security-glue'

const h = vi.hoisted(() => ({ getCurrentUser: vi.fn(), pendingSecondFactor: vi.fn(), redirect: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: {
        getCurrentUser: h.getCurrentUser,
        pendingSecondFactor: h.pendingSecondFactor,
        signInPath: () => '/signin',
    },
    isSimulated: true,
}))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        h.redirect(to)
        throw new Error('NEXT_REDIRECT')
    },
}))
vi.mock('next-intl/server', () => ({ setRequestLocale: () => {} }))

const FACTOR = { factors: ['authenticator'], backupCodes: true }

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.getCurrentUser.mockResolvedValue(null)
    h.pendingSecondFactor.mockResolvedValue(null)
})

async function page(returnTo?: string) {
    return (await SecurityPage({
        params: Promise.resolve({ locale: 'en' }),
        searchParams: Promise.resolve(returnTo === undefined ? {} : { returnTo }),
    })) as { type: unknown; props: { initial?: unknown; returnTo?: string } }
}

describe('the security page', () => {
    test('shows a signed-in person their own state, with nowhere they were going, whatever the URL says', async () => {
        h.getCurrentUser.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        const shown = await page('/en/dashboard')
        expect(shown.type).toBe(SecurityGlue)
        expect(shown.props).toMatchObject({ initial: FACTOR })
        expect(shown.props.returnTo).toBeUndefined()
        expect(h.pendingSecondFactor).not.toHaveBeenCalled()
    })

    test('serves a person whose session lacks a required second factor, and takes them on to returnTo', async () => {
        h.pendingSecondFactor.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        expect((await page('/en/profile')).props).toMatchObject({ initial: FACTOR, returnTo: '/en/profile' })
        expect((await page()).props.returnTo).toBe('/en/dashboard')
        expect((await page('//evil.example')).props.returnTo).toBe('/en/dashboard')
        expect(h.redirect).not.toHaveBeenCalled()
    })

    test('sends nobody signed in to sign in', async () => {
        await expect(page()).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenCalledWith('/en/signin')
    })
})
