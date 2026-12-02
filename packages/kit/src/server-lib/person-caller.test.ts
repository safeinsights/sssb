import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { AuthUser, MemberStanding } from '../ports/auth'
import { AuthRequiredError, NotFoundError } from '../ports/errors'
import type { PersonCredentialVerifier, VerifiedPersonCredential } from './person-caller'

// The resolver against the fake database (the fixture seam's world: tenant `harbor`, its org `depot`), with the auth
// port replaced by a stub whose session and member standing each case sets, so a case can tell which one was read.
const tmp = makeTestTmpDir('app-person-caller-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const session: { user: AuthUser | null } = { user: null }
const standing: { member: MemberStanding | null } = { member: null }
const reads = { session: 0, member: 0 }
vi.mock('../adapters/index', async () => ({
    db: (await import('../adapters/fake/db')).fakeDb,
    auth: {
        requireUser: async () => {
            reads.session++
            if (!session.user) throw new AuthRequiredError()
            return session.user
        },
        getMember: async () => {
            reads.member++
            return standing.member
        },
    },
}))

const { requirePersonCaller } = await import('./person-caller')
const { fakeDb } = await import('../adapters/fake/db')
const { tenantIdForSlug } = await import('../db/tenant-lookup')
const { orgIdForSlug } = await import('../db/org-lookup')

const HEADER = 'x-fixture-badge'
let harbor = ''
let depot = ''

beforeEach(async () => {
    harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
    depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
    session.user = {
        id: 'user-session',
        name: 'Sam Session',
        email: 'sam@example.test',
        emailVerified: true,
        tenantSlug: 'harbor',
        orgSlug: 'depot',
        role: 'admin',
        restricted: false,
        locale: 'en',
    } as AuthUser
    standing.member = { role: 'member', restricted: false } as MemberStanding
    reads.session = 0
    reads.member = 0
})

/** A verifier that knows one token, `good`, bound to `harbor`/`depot` for `user-token`. */
function verifier(override: Partial<VerifiedPersonCredential> = {}): PersonCredentialVerifier & { seen: string[] } {
    const seen: string[] = []
    return {
        header: HEADER,
        seen,
        verify: async (token) => {
            seen.push(token)
            if (token !== 'good') return null
            return {
                userId: 'user-token',
                tenantId: harbor,
                orgId: depot,
                credential: { kind: 'fixture-badge', id: 'badge-1' },
                ...override,
            }
        },
    }
}

const request = (headers: Record<string, string> = {}) =>
    new Request('http://app.test/api/dockets', { method: 'POST', headers })

describe('requirePersonCaller: no token header', () => {
    test('resolves the session, acting in its active org, and reads no token', async () => {
        const v = verifier()
        const caller = await requirePersonCaller(request(), v)
        expect(caller.actor).toMatchObject({ kind: 'person', userId: 'user-session', credential: { kind: 'session' } })
        expect(caller.actor.activeOrgId).toBe(depot)
        expect(caller).toMatchObject({ tenantId: harbor, org: { id: depot, slug: 'depot' } })
        expect(caller.user?.id).toBe('user-session')
        expect(v.seen).toEqual([])
    })

    test('signed out is AuthRequiredError', async () => {
        session.user = null
        await expect(requirePersonCaller(request(), verifier())).rejects.toBeInstanceOf(AuthRequiredError)
    })

    test('a session whose active org has no row is NotFoundError', async () => {
        session.user = { ...session.user!, orgSlug: 'no-such-org' }
        await expect(requirePersonCaller(request(), verifier())).rejects.toBeInstanceOf(NotFoundError)
    })

    test('`Authorization: Bearer` is not a token: the session is read', async () => {
        const v = verifier()
        const caller = await requirePersonCaller(request({ authorization: 'Bearer good' }), v)
        expect(caller.actor.credential?.kind).toBe('session')
        expect(v.seen).toEqual([])
    })
})

describe('requirePersonCaller: a token header', () => {
    test("a token that verifies is its person, with the token's credential, standing read now", async () => {
        const caller = await requirePersonCaller(request({ [HEADER]: ' good ' }), verifier())
        expect(caller.actor).toEqual({
            kind: 'person',
            credential: { kind: 'fixture-badge', id: 'badge-1' },
            userId: 'user-token',
            role: 'member',
            restricted: false,
            activeOrgId: depot,
            manageAll: false,
        })
        expect(caller).toMatchObject({ tenantId: harbor, org: { id: depot, slug: 'depot' }, user: null })
        expect(reads.member).toBe(1)
    })

    test('wins over a session on the same request, which is not read', async () => {
        const caller = await requirePersonCaller(request({ [HEADER]: 'good', cookie: 'session=1' }), verifier())
        expect(caller.actor.credential?.kind).toBe('fixture-badge')
        expect(reads.session).toBe(0)
    })

    // The probe for "never a fall back to the session": each of these has a signed-in session that would resolve.
    test.each([
        ['a token that does not verify', { [HEADER]: 'forged' }],
        ['an empty header', { [HEADER]: '' }],
        ['a blank header', { [HEADER]: '   ' }],
    ])('%s is AuthRequiredError, never the session', async (_, headers) => {
        await expect(requirePersonCaller(request(headers), verifier())).rejects.toBeInstanceOf(AuthRequiredError)
        expect(reads.session).toBe(0)
    })

    test('a person no longer a member of the org is AuthRequiredError', async () => {
        standing.member = null
        await expect(requirePersonCaller(request({ [HEADER]: 'good' }), verifier())).rejects.toBeInstanceOf(
            AuthRequiredError,
        )
        expect(reads.session).toBe(0)
    })

    test("a credential bound to an org that is not its tenant's is AuthRequiredError", async () => {
        const lakeside = (await tenantIdForSlug(fakeDb, 'lakeside'))!
        await expect(
            requirePersonCaller(request({ [HEADER]: 'good' }), verifier({ tenantId: lakeside })),
        ).rejects.toBeInstanceOf(AuthRequiredError)
    })

    test.each([
        ['a session kind', { credential: { kind: 'session', id: 'x' } }],
        ['the inbound-email kind', { credential: { kind: 'inbound-email', id: 'x' } }],
        ['an empty credential id', { credential: { kind: 'fixture-badge', id: '' } }],
        ['an empty user id', { userId: '' }],
        ['an org id that is not a uuid', { orgId: 'depot' }],
        ['a tenant id that is not a uuid', { tenantId: 'harbor' }],
        ['a malformed kind', { credential: { kind: 'Badge Kind', id: 'x' } }],
    ])('a verifier that returns %s is a programming error', async (_, override) => {
        const v = verifier(override as Partial<VerifiedPersonCredential>)
        await expect(requirePersonCaller(request({ [HEADER]: 'good' }), v)).rejects.toThrow(/requirePersonCaller/)
        expect(reads.member).toBe(0)
    })
})

describe('requirePersonCaller: the header name', () => {
    test.each(['authorization', 'cookie', 'X-Fixture-Badge', 'x-', 'content-type', 'x_badge'])(
        'refuses %s',
        async (header) => {
            await expect(requirePersonCaller(request(), { ...verifier(), header })).rejects.toThrow(/x- and lowercase/)
        },
    )
})
