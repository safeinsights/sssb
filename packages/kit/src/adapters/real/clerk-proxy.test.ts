// @vitest-environment node
import { createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { NextRequest, NextResponse, type NextFetchEvent, type NextProxy } from 'next/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// Clerk's middleware, faked after @clerk/nextjs 7.10 (`clerkMiddleware`, and `decorateRequest` with
// `setRequestHeadersOnNextResponse` in its server utils), with no network and no keys. It hands its handler the very
// request it was given, and then, only for a "next" or a same-origin rewrite, turns the answer into a rewrite and writes
// its own `x-clerk-auth-*` request headers onto it, building Next's override list from that request when the answer
// has none. A redirect, or a rewrite to another origin, it returns as it is. `h.handshake` makes it answer with its
// handshake redirect without calling the handler; `h.substitute` makes it hand the handler a different object.
const h = vi.hoisted(() => ({
    options: [] as unknown[],
    shown: [] as (string | null)[],
    shownCookies: [] as (string | null)[],
    given: [] as unknown[],
    handshake: false,
    substitute: false,
}))
vi.mock('@clerk/nextjs/server', async () => {
    const { NextRequest: Request, NextResponse: Response } = await import('next/server')
    return {
        clerkMiddleware: (
            handler: (auth: unknown, request: NextRequest, event: unknown) => Promise<Response | undefined>,
            options: unknown,
        ) => {
            h.options.push(options)
            return async (request: NextRequest, event: unknown) => {
                h.shown.push(request.headers.get('authorization'))
                h.shownCookies.push(request.headers.get('cookie'))
                h.given.push(request)
                if (h.handshake) return Response.redirect('https://clerk.example.org/v1/client/handshake')
                const handed = h.substitute ? new Request(request.url, { headers: request.headers }) : request
                const response = (await handler(() => null, handed, event)) ?? Response.next()
                if (response.headers.get('location')) return response
                let rewrite: URL | undefined
                if (response.headers.get('x-middleware-next') === '1') {
                    response.headers.delete('x-middleware-next')
                    rewrite = new URL(request.url)
                }
                const rewritten = response.headers.get('x-middleware-rewrite')
                if (rewritten) {
                    rewrite = new URL(rewritten)
                    if (rewrite.origin !== new URL(request.url).origin) return response
                }
                if (rewrite) {
                    if (!response.headers.get('x-middleware-override-headers')) {
                        response.headers.set('x-middleware-override-headers', [...request.headers.keys()].join(','))
                        request.headers.forEach((value, key) =>
                            response.headers.set(`x-middleware-request-${key}`, value),
                        )
                    }
                    for (const [key, value] of [
                        ['x-clerk-auth-status', 'signed-out'],
                        ['x-clerk-auth-token', ''],
                    ] as const) {
                        const listed = response.headers.get('x-middleware-override-headers')
                        response.headers.set('x-middleware-override-headers', `${listed},${key}`)
                        response.headers.set(`x-middleware-request-${key}`, value)
                    }
                    response.headers.set('x-middleware-rewrite', rewrite.href)
                }
                return response
            }
        },
    }
})

import { withClerk } from './clerk-proxy'

/**
 * The headers the route receives: Next's merge of a proxy's answer into the incoming request (`resolve-routes.js` in
 * Next 16.4): with an override list, exactly the listed headers, each from `x-middleware-request-<name>`; without one,
 * the request's own.
 */
function forwarded(request: NextRequest, response: Response | null | undefined | void): Headers {
    const listed = response?.headers.get('x-middleware-override-headers')
    if (!response || !listed) return new Headers(request.headers)
    const headers = new Headers()
    for (const key of new Set(listed.split(',').map((name) => name.trim()))) {
        const value = response.headers.get(`x-middleware-request-${key}`)
        if (value !== null) headers.set(key, value)
    }
    return headers
}

const event = { waitUntil: () => {} } as unknown as NextFetchEvent
function rsaPem(modulusLength: number) {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
        modulusLength,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    return { publicKey: publicKey.trim(), privateKey: privateKey.trim() }
}
const { publicKey: pem, privateKey } = rsaPem(2048)
const { publicKey: newPem } = rsaPem(3072)
/** A public key of that size with no private half, which takes no time to make: only its form is read here. */
function publicKeyOf(bits: number): string {
    const modulus = randomBytes(bits / 8)
    modulus[0]! |= 0x80
    modulus[modulus.length - 1]! |= 1
    const jwk = { kty: 'RSA', n: modulus.toString('base64url'), e: 'AQAB' }
    return String(createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'pem' })).trim()
}
/** What a PEM holds between its BEGIN and END lines, on one line. */
const bodyOf = (key: string) => key.replace(/-----[A-Z ]+-----|\s/g, '')

function serviceCall(path = '/api/service/jobs') {
    return new NextRequest(`https://app.example.org${path}`, {
        method: 'POST',
        headers: {
            authorization: 'Bearer ak_x',
            'x-sssb-service-token': 'a.b.c',
            'x-clerk-auth-status': 'signed-in',
        },
        body: '{}',
    })
}

beforeEach(() => {
    // The tests below set the Clerk settings they need; none comes from the shell running them.
    vi.stubEnv('CLERK_JWT_KEY', undefined)
    vi.stubEnv('CLERK_AUTHORIZED_PARTIES', undefined)
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', undefined)
})

afterEach(() => {
    vi.unstubAllEnvs()
    h.options = []
    h.shown = []
    h.shownCookies = []
    h.given = []
    h.handshake = false
    h.substitute = false
})

describe('withClerk', () => {
    test("runs the app's proxy as Clerk's handler, on the request itself when it has no Authorization", async () => {
        const request = new NextRequest('https://app.example.org/en/items')
        const appProxy = vi.fn(() => NextResponse.next())
        const response = await withClerk(appProxy)(request, event)
        expect(appProxy).toHaveBeenCalledWith(request, event)
        expect(h.shown).toEqual([null])
        expect(forwarded(request, response).get('x-clerk-auth-status')).toBe('signed-out')
    })

    test.each([
        ['a next', () => NextResponse.next()],
        ['nothing', () => undefined],
        [
            'a next with its own list of request headers',
            (request: NextRequest) => NextResponse.next({ request: { headers: new Headers(request.headers) } }),
        ],
        ['a same-origin rewrite', () => NextResponse.rewrite('https://app.example.org/api/v2/jobs')],
    ])(
        "hides Authorization from Clerk and forwards it to the route, Clerk's auth headers over the client's, when the app's proxy answers %s",
        async (_shape, answer) => {
            const request = serviceCall()
            const appProxy = vi.fn(answer)
            const response = await withClerk(appProxy)(request, event)
            expect(h.shown).toEqual([null]) // Clerk read no token from the header
            expect(appProxy.mock.calls[0]?.[0]).toBe(request)
            const headers = forwarded(request, response)
            expect(headers.get('authorization')).toBe('Bearer ak_x')
            // A machine caller's own header, on an old address's rewrite above all (docs/recipes/legacy-machine-api.md).
            expect(headers.get('x-sssb-service-token')).toBe('a.b.c')
            expect(headers.get('x-clerk-auth-status')).toBe('signed-out')
        },
    )

    test("forwards the request's own headers on a rewrite to another origin, which Clerk leaves alone", async () => {
        const request = serviceCall()
        const response = await withClerk(() => NextResponse.rewrite('https://elsewhere.example.org/jobs'))(
            request,
            event,
        )
        expect(response?.headers.get('x-middleware-override-headers')).toBeNull()
        expect(forwarded(request, response).get('authorization')).toBe('Bearer ak_x')
    })

    test("leaves out Authorization when the app's proxy left it out of its own list", async () => {
        const request = serviceCall()
        const response = await withClerk((original) => {
            const headers = new Headers(original.headers)
            headers.delete('authorization')
            return NextResponse.next({ request: { headers } })
        })(request, event)
        expect(forwarded(request, response).get('authorization')).toBeNull()
    })

    test.each([
        ["the app's proxy redirects", () => NextResponse.redirect('https://app.example.org/en/signin'), false],
        ['Clerk answers with its handshake redirect', () => NextResponse.next(), true],
    ])('answers with the redirect when %s', async (_case, answer, handshake) => {
        h.handshake = handshake
        const response = await withClerk(answer)(serviceCall(), event)
        expect(response?.headers.get('location')).toMatch(/^https:/)
        expect(response?.headers.get('x-middleware-override-headers')).toBeNull()
    })

    test('fails rather than hand the app a request it was not given', async () => {
        h.substitute = true
        await expect(withClerk(() => NextResponse.next())(serviceCall(), event)).rejects.toThrow(
            /handed its handler a request it was not given/,
        )
    })

    test('passes CLERK_JWT_KEY on as jwtKey, which Clerk does not read from the environment itself', () => {
        vi.stubEnv('CLERK_JWT_KEY', pem)
        withClerk(() => undefined)
        vi.stubEnv('CLERK_JWT_KEY', '')
        withClerk(() => undefined)
        expect(h.options).toEqual([{ jwtKey: pem }, {}])
    })

    test('reads a key held on one line with escaped newlines', () => {
        vi.stubEnv('CLERK_JWT_KEY', `  ${pem.replace(/\n/g, '\\n')}  `)
        withClerk(() => undefined)
        expect(h.options).toEqual([{ jwtKey: pem }])
    })

    test.each([
        ['a comma', ','],
        ['a comma and spaces', ' , '],
        ['a comma on a line of its own', '\n,\n'],
        ['a comma and an escaped newline', ',\\n'],
    ])('passes two keys with %s between them on as an array, in their order', (_between, between) => {
        vi.stubEnv('CLERK_JWT_KEY', `${pem}${between}${newPem}`)
        withClerk(() => undefined)
        vi.stubEnv('CLERK_JWT_KEY', `${newPem}${between}${pem}`.replace(/\n/g, '\\n'))
        withClerk(() => undefined)
        expect(h.options).toEqual([{ jwtKey: [pem, newPem] }, { jwtKey: [newPem, pem] }])
    })

    test.each([
        ['3072 bits', newPem],
        ['4096 bits', publicKeyOf(4096)],
        ['Windows line breaks', pem.replace(/\n/g, '\r\n')],
        ['its line breaks turned into spaces', pem.replace(/\n/g, ' ')],
    ])('takes one key with %s, as the string it is', (_kind, value) => {
        vi.stubEnv('CLERK_JWT_KEY', value)
        withClerk(() => undefined)
        expect(h.options).toEqual([{ jwtKey: value }])
    })

    test('treats a blank CLERK_JWT_KEY as unset', () => {
        vi.stubEnv('CLERK_JWT_KEY', ' \n ')
        withClerk(() => undefined)
        expect(h.options).toEqual([{}])
    })

    const ecPem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' })
    const cut = pem
        .split('\n')
        .filter((_line, index) => index !== 2)
        .join('\n')
    const refusals: [kind: string, value: string, problem: string][] = [
        ['not a key', 'not-a-key', 'does not start with -----BEGIN PUBLIC KEY-----'],
        ['a private key', privateKey, 'does not start with -----BEGIN PUBLIC KEY-----'],
        ['the base64 body alone', bodyOf(pem), 'does not start with -----BEGIN PUBLIC KEY-----'],
        ['a key in quotes', `"${pem}"`, 'does not start with -----BEGIN PUBLIC KEY-----'],
        ['two keys with no comma', `${pem}\n${newPem}`, 'holds two keys with no comma between them'],
        ['a key and a comment', `${pem}\n# old`, 'is not one whole PEM public key, or has something after it'],
        ['a key with no END line', pem.split('\n').slice(0, -1).join('\n'), 'is not one whole PEM public key'],
        ['a key short of a character', pem.replace('IDAQAB', 'IDAQA'), 'is not valid base64'],
        ['a key short of a line', cut, 'does not hold a public key that can be read'],
        ['not RSA', String(ecPem).trim(), 'is not an RSA key'],
        ['a 1024-bit key', publicKeyOf(1024), 'is a key of 1024 bits, and SSSB takes 2048 to 4096'],
        ['an 8192-bit key', publicKeyOf(8192), 'is a key of 8192 bits, and SSSB takes 2048 to 4096'],
    ]
    /** What `withClerk` refuses `value` with, having checked that no run of the value's own characters is in it. */
    function refusal(value: string): string {
        vi.stubEnv('CLERK_JWT_KEY', value)
        let message = ''
        try {
            withClerk(() => undefined)
        } catch (error) {
            message = (error as Error).message
        }
        const material = value.replace(/-----[A-Z ]+-----/g, '').match(/[A-Za-z0-9+/=]{12,}/g) ?? []
        for (const run of material) expect(message).not.toContain(run.slice(0, 12))
        return message
    }

    test.each(refusals)('refuses a CLERK_JWT_KEY that is %s, rather than signing everyone out', (_kind, value, why) => {
        expect(refusal(value)).toContain(`CLERK_JWT_KEY: the value ${why}`)
        expect(h.options).toEqual([])
    })

    test.each(refusals)('refuses both when one of two is %s, naming which', (_kind, value, why) => {
        expect(refusal(`${newPem},${value}`)).toContain(`CLERK_JWT_KEY: entry 2 of 2 ${why}`)
        expect(refusal(`${value},${newPem}`)).toContain(`CLERK_JWT_KEY: entry 1 of 2 ${why}`)
        expect(h.options).toEqual([])
    })

    test.each([
        ['a comma at the end', `${pem},`, 'entry 2 of 2 is empty'],
        ['a comma at the end, on a line of its own', `${pem}\n,\n`, 'entry 2 of 2 is empty'],
        ['a comma at the start', `,${pem}`, 'entry 1 of 2 is empty'],
        ['a comma too many', `${pem},,${newPem}`, 'entry 2 of 3 is empty'],
        ['nothing but a comma', ',', 'entry 1 of 2 is empty; entry 2 of 2 is empty'],
        ['the same key twice', `${pem},${pem}`, 'entry 2 of 2 is the same key as entry 1'],
        [
            'the same key, its lines broken another way',
            `${pem},${pem.replace(/\n/g, ' ')}`,
            'is the same key as entry 1',
        ],
        ['two mistakes', `${pem},x,${pem}`, 'entry 2 of 3 does not start with'],
        ['two mistakes', `${pem},x,${pem}`, '; entry 3 of 3 is the same key as entry 1'],
    ])('refuses a list with %s', (_kind, value, why) => {
        expect(refusal(value)).toContain(why)
        expect(h.options).toEqual([])
    })

    test('passes CLERK_AUTHORIZED_PARTIES on as authorizedParties, beside jwtKey, and nothing when it is unset', () => {
        vi.stubEnv('CLERK_AUTHORIZED_PARTIES', 'https://app.example.org, https://preview.example.org')
        withClerk(() => undefined)
        vi.stubEnv('CLERK_JWT_KEY', pem)
        withClerk(() => undefined)
        vi.stubEnv('CLERK_AUTHORIZED_PARTIES', undefined)
        withClerk(() => undefined)
        const authorizedParties = ['https://app.example.org', 'https://preview.example.org']
        expect(h.options).toEqual([{ authorizedParties }, { jwtKey: pem, authorizedParties }, { jwtKey: pem }])
    })

    test('refuses to load with CLERK_AUTHORIZED_PARTIES unset under NODE_ENV=production, and loads under next dev', () => {
        vi.stubEnv('CLERK_AUTHORIZED_PARTIES', undefined)
        vi.stubEnv('NODE_ENV', 'production')
        expect(() => withClerk(() => undefined)).toThrow(/CLERK_AUTHORIZED_PARTIES is unset under NODE_ENV=production/)
        vi.stubEnv('CLERK_AUTHORIZED_PARTIES', 'https://app.example.org')
        withClerk(() => undefined)
        vi.stubEnv('CLERK_AUTHORIZED_PARTIES', undefined)
        vi.stubEnv('NODE_ENV', 'development')
        withClerk(() => undefined)
        expect(h.options).toEqual([{ authorizedParties: ['https://app.example.org'] }, {}])
    })

    test('refuses a malformed CLERK_AUTHORIZED_PARTIES when it loads, rather than turn the check off', () => {
        vi.stubEnv('CLERK_AUTHORIZED_PARTIES', '')
        expect(() => withClerk(() => undefined)).toThrow(/CLERK_AUTHORIZED_PARTIES: "" is empty/)
        vi.stubEnv('CLERK_AUTHORIZED_PARTIES', 'https://app.example.org/')
        expect(() => withClerk(() => undefined)).toThrow(/CLERK_AUTHORIZED_PARTIES: .* is not a bare origin/)
        expect(h.options).toEqual([])
    })

    describe('the handshake cookies of a live instance on a parent domain (safeinsights/sssb#1275)', () => {
        const STRAY = '__clerk_handshake=a.b.c; __clerk_handshake_nonce=n'
        function pageRequest(cookie: string | null, authorization?: string) {
            const headers = { ...(cookie !== null && { cookie }), ...(authorization && { authorization }) }
            return new NextRequest('https://app.test.example.org/en', { headers })
        }
        async function run(key: string | undefined, request: NextRequest) {
            vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', key)
            const appProxy = vi.fn<NextProxy>(() => NextResponse.next())
            const response = await withClerk(appProxy)(request, event)
            return { appProxy, headers: forwarded(request, response) }
        }

        test.each([
            ['between others', '__session=a; __clerk_handshake=x.y.z; theme=dark', '__session=a; theme=dark'],
            ['first', `${STRAY}; __session=a`, '__session=a'],
            ['last', `__session=a; ${STRAY}`, '__session=a'],
            ['more than once', '__clerk_handshake=1; a=1; __clerk_handshake=2', 'a=1'],
            [
                'with no space, or odd space, around them',
                'a=1;__clerk_handshake=x;b=2;\t__clerk_handshake_nonce =n',
                'a=1;b=2',
            ],
            ['alone', STRAY, null],
        ])('on a test key, hides them from Clerk when they come %s', async (_where, sent, shown) => {
            const request = pageRequest(sent)
            const { appProxy, headers } = await run('pk_test_x', request)
            expect(h.shownCookies).toEqual([shown])
            expect(appProxy.mock.calls[0]?.[0]).toBe(request) // the app's proxy still gets the request as it was sent
            expect(headers.get('cookie')).toBe(shown)
        })

        test('on a test key, leaves every other cookie byte for byte as it was sent', async () => {
            const others = [
                'a="quoted, value"',
                'b=x=y==',
                'c=%7B%22k%22%3A1%7D',
                'dup=1',
                'dup=2',
                'bare',
                'empty=',
                '__clerk_handshake_other=1',
                'x__clerk_handshake=1',
                '\u00a0__clerk_handshake=1',
                '__clerk_handshake',
                '__Clerk_Handshake=1',
                'v=__clerk_handshake=1',
                'latin=caf\u00e9',
            ].join('; ')
            const { headers } = await run('pk_test_x', pageRequest(`${others}; ${STRAY}`))
            expect(h.shownCookies).toEqual([others])
            expect(headers.get('cookie')).toBe(others)
        })

        test('on a test key, hides them beside Authorization, which the route still gets', async () => {
            const { headers } = await run('pk_test_x', pageRequest(`a=1; ${STRAY}`, 'Bearer ak_x'))
            expect(h.shown).toEqual([null])
            expect(h.shownCookies).toEqual(['a=1'])
            expect(headers.get('authorization')).toBe('Bearer ak_x')
            expect(headers.get('cookie')).toBe('a=1')
        })

        test.each([
            ['a live key', 'pk_live_x', `a=1; ${STRAY}`],
            ['no key', undefined, `a=1; ${STRAY}`],
            ['a test key and neither cookie', 'pk_test_x', 'a=1; v=__clerk_handshake'],
            ['a test key, neither cookie and a no-break space at the end', 'pk_test_x', 'a=1; v=x\u00a0'],
            ['a test key and no cookie at all', 'pk_test_x', null],
        ])('passes on the very request it was given with %s', async (_case, key, cookie) => {
            const request = pageRequest(cookie)
            const { headers } = await run(key, request)
            expect(h.given[0]).toBe(request)
            expect(h.shownCookies).toEqual([cookie])
            expect(headers.get('cookie')).toBe(cookie)
        })
    })
})
