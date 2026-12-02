import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `emailVerified` as the Clerk adapter reads it (safeinsights/sssb#367), with Clerk's server SDK replaced: true only
 * when the PRIMARY address's verification status is exactly `verified`, on all four reads that carry it (the signed-in
 * user, a member's standing, and the identity source's two). Never run against a real Clerk instance (cutover row
 * `auth-dev`).
 */
type Verification = { status?: string | null } | null | undefined
interface Address {
    emailAddress: string
    verification?: Verification
}

const h = vi.hoisted(() => ({
    primary: undefined as unknown,
    emailAddresses: [] as unknown[],
}))

const account = () => ({
    banned: false,
    fullName: 'Ada Lane',
    primaryEmailAddress: h.primary,
    emailAddresses: h.emailAddresses,
    publicMetadata: {},
    unsafeMetadata: {},
})

vi.mock('@clerk/nextjs/server', () => ({
    auth: async () => ({ userId: 'user_1' }),
    currentUser: async () => account(),
    clerkClient: async () => ({
        organizations: {
            getOrganization: async () => ({ id: 'org_1' }),
            getOrganizationMembershipList: async () => ({
                data: [{ publicMetadata: { role: 'member' }, publicUserData: { userId: 'user_1' } }],
                totalCount: 1,
            }),
        },
        users: {
            getOrganizationMembershipList: async () => ({
                data: [
                    { organization: { slug: 'depot', id: 'org_1', name: 'Depot' }, publicMetadata: { role: 'member' } },
                ],
                totalCount: 1,
            }),
            getUser: async () => account(),
        },
    }),
}))
vi.mock('@clerk/nextjs/errors', () => ({ isClerkAPIResponseError: () => false }))

beforeEach(() => {
    h.primary = undefined
    h.emailAddresses = []
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('NEXT_PUBLIC_CLERK_KEYLESS_DISABLED', '1')
})
afterEach(() => {
    vi.unstubAllEnvs()
})

const address = (verification: Verification): Address => ({ emailAddress: 'ada@example.test', verification })

async function reads() {
    const { realAuth, clerkIdentitySource } = await import('./auth')
    return {
        user: (await realAuth.getCurrentUser())?.emailVerified,
        standing: (await realAuth.getMember('depot', 'user_1'))?.emailVerified,
        current: (await clerkIdentitySource.current())?.emailVerified,
        account: (await clerkIdentitySource.account('user_1'))?.emailVerified,
    }
}

describe('the Clerk adapter says whether the primary address is verified', () => {
    it('is true on every read for a primary address Clerk marks verified', async () => {
        h.primary = address({ status: 'verified' })
        expect(await reads()).toEqual({ user: true, standing: true, current: true, account: true })
    })

    it.each([
        ['unverified', { status: 'unverified' }],
        ['expired', { status: 'expired' }],
        ['failed', { status: 'failed' }],
        ['transferable', { status: 'transferable' }],
        ['a status Clerk may add later', { status: 'verified-ish' }],
        ['differently cased', { status: 'Verified' }],
        ['a null status', { status: null }],
        ['a verification with no status', {}],
        ['a null verification', null],
        ['no verification at all', undefined],
    ] as const)('is false on every read for %s', async (_, verification) => {
        h.primary = address(verification)
        expect(await reads()).toEqual({ user: false, standing: false, current: false, account: false })
    })

    it('is false on every read for an account with no primary address, whose email is empty', async () => {
        h.primary = undefined
        expect(await reads()).toEqual({ user: false, standing: false, current: false, account: false })
        const { realAuth } = await import('./auth')
        expect(await realAuth.getCurrentUser()).toMatchObject({ email: '', emailVerified: false })
    })

    it('counts the primary address only: a verified secondary address does not make an unverified primary one verified', async () => {
        h.primary = address({ status: 'unverified' })
        h.emailAddresses = [h.primary, { emailAddress: 'other@example.test', verification: { status: 'verified' } }]
        expect(await reads()).toEqual({ user: false, standing: false, current: false, account: false })
    })

    it('is a boolean, never the status string it was read from', async () => {
        h.primary = address({ status: 'verified' })
        const { realAuth } = await import('./auth')
        expect((await realAuth.requireUser()).emailVerified).toBe(true)
    })
})
