// @vitest-environment node
import { createSign, generateKeyPairSync } from 'node:crypto'
import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

/**
 * `withClerk` (./clerk-proxy.ts) around Clerk's REAL middleware with a DEVELOPMENT instance's key (`pk_test_`), and the
 * handshake cookies of a live instance on a parent domain in the request (safeinsights/sssb#1275). Offline, as
 * ./clerk-proxy.clerk.test.ts is, which runs a live instance: Clerk reads its keys once, when its modules load.
 */

function rsa() {
    return generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
}
const { publicKey, privateKey } = rsa()
const liveInstanceKey = rsa().privateKey

const PAGE = 'https://app.test.example.org/en'
const DEV_BROWSER = '__clerk_db_jwt=dvb_test'

function jwt(payload: object, key: string): string {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const signed = `${encode({ alg: 'RS256', typ: 'JWT', kid: 'ins_test', cat: 'cl_B7d4PD111AAA' })}.${encode(payload)}`
    return `${signed}.${createSign('RSA-SHA256').update(signed).sign(key).toString('base64url')}`
}

const now = Math.floor(Date.now() / 1000)
const session = jwt(
    {
        sub: 'user_test',
        sid: 'sess_test',
        iss: 'https://test.clerk.accounts.dev',
        iat: now - 5,
        nbf: now - 5,
        exp: now + 600,
    },
    privateKey,
)
const signedIn = `${DEV_BROWSER}; __session=${session}; __client_uat=${now - 5}`

function handshakeToken(key: string): string {
    return jwt({ handshake: [`__session=${session}; Path=/`, `__client_uat=${now - 5}; Path=/`] }, key)
}

const event = { waitUntil: () => {} } as unknown as NextFetchEvent
const fetchSpy = vi.fn(() => Promise.reject(new Error('Clerk tried to reach the network')))

async function answerTo(cookie: string, url = PAGE, method = 'GET') {
    const { withClerk } = await import('./clerk-proxy')
    const headers = { cookie, 'sec-fetch-dest': 'document', accept: 'text/html' }
    const request = new NextRequest(url, { method, headers })
    const response = await withClerk(() => NextResponse.next())(request, event)
    return {
        status: response?.status,
        location: response?.headers.get('location') ?? null,
        auth: response?.headers.get('x-middleware-request-x-clerk-auth-status') ?? null,
        setCookie: response?.headers.getSetCookie() ?? [],
    }
}

beforeAll(() => {
    const key = `pk_test_${Buffer.from('test.clerk.accounts.dev$').toString('base64')}`
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', key)
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_test_test')
    vi.stubEnv('CLERK_JWT_KEY', publicKey)
    vi.stubEnv('CLERK_AUTHORIZED_PARTIES', undefined)
    vi.stubGlobal('fetch', fetchSpy)
})

afterEach(() => {
    // A nonce Clerk was shown would have been exchanged at its API.
    const calls = fetchSpy.mock.calls.length
    fetchSpy.mockClear()
    expect(calls).toBe(0)
})

afterAll(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
})

describe("withClerk around Clerk's own middleware, on a development instance", () => {
    const stray = [
        ['a handshake token signed by another instance', `__clerk_handshake=${handshakeToken(liveInstanceKey)}`],
        ['a handshake nonce of another instance', '__clerk_handshake_nonce=live-nonce'],
    ] as const

    test.each(stray)(
        'answers with the page when the cookies hold %s, signed out or in as without it',
        async (_, cookie) => {
            const page = { status: 200, location: null, setCookie: [] }
            expect(await answerTo(`${DEV_BROWSER}; ${cookie}`)).toEqual({ ...page, auth: 'signed-out' })
            expect(await answerTo(`${cookie}; ${signedIn}`)).toEqual({ ...page, auth: 'signed-in' })
        },
    )

    test.each(stray)('does not turn a form post into a handshake redirect beside %s', async (_, cookie) => {
        // With no dev-browser cookie Clerk redirects a GET for a document, and only a GET.
        const signedOut = { status: 200, location: null, auth: 'signed-out', setCookie: [] }
        expect(await answerTo(cookie, PAGE, 'POST')).toEqual(signedOut)
        expect((await answerTo(cookie)).location).toMatch(
            /^https:\/\/test\.clerk\.accounts\.dev\/v1\/client\/handshake/,
        )
    })

    test("takes no session from a handshake cookie, not even one this instance's own key signed", async () => {
        const answer = await answerTo(`${DEV_BROWSER}; __clerk_handshake=${handshakeToken(privateKey)}`)
        expect(answer).toEqual({ status: 200, location: null, auth: 'signed-out', setCookie: [] })
    })

    test.each(stray)('still completes its own handshake, from the query string, beside %s', async (_, cookie) => {
        const back = `${PAGE}?tab=1&__clerk_handshake=${handshakeToken(privateKey)}`
        expect(await answerTo(`${DEV_BROWSER}; ${cookie}`, back)).toEqual({
            status: 307,
            location: `${PAGE}?tab=1`,
            auth: null,
            setCookie: [`__session=${session}; Path=/`, `__client_uat=${now - 5}; Path=/`],
        })
    })

    test('still throws for a handshake of its own that it cannot verify: a wrong key pair is not hidden', async () => {
        const back = `${PAGE}?__clerk_handshake=${handshakeToken(liveInstanceKey)}`
        await expect(answerTo(DEV_BROWSER, back)).rejects.toThrow(/Handshake token verification failed/)
    })
})
