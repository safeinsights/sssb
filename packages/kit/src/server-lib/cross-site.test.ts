// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { parentDomainProblem, refuseCrossSite, refuseCrossSiteAcceptingForms } from './cross-site'

function request(method: string, headers: Record<string, string> = {}): Request {
    return new Request('https://app.example.test/api/things', { method, headers })
}

const JSON_TYPE = { 'content-type': 'application/json' }

async function refusal(response: Response | null): Promise<[number, unknown] | null> {
    return response === null ? null : [response.status, await response.json()]
}

describe('refuseCrossSite', () => {
    test('a JSON mutation with no Sec-Fetch-Site passes: a machine caller, or a browser that sends none', async () => {
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            expect(await refusal(refuseCrossSite(request(method, JSON_TYPE))), method).toBeNull()
        }
    })

    test.each(['same-origin', 'none', 'Same-Origin'])('Sec-Fetch-Site %s passes', async (site) => {
        expect(await refusal(refuseCrossSite(request('POST', { ...JSON_TYPE, 'sec-fetch-site': site })))).toBeNull()
    })

    test.each(['cross-site', 'same-site', 'something-new'])(
        'Sec-Fetch-Site %s is refused 403 on every mutating verb, whatever the content type',
        async (site) => {
            for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                expect(
                    await refusal(refuseCrossSite(request(method, { ...JSON_TYPE, 'sec-fetch-site': site }))),
                    method,
                ).toEqual([403, { error: 'cross-site' }])
            }
        },
    )

    test.each([
        ['text/plain', 'text/plain;charset=UTF-8'],
        ['a form', 'application/x-www-form-urlencoded'],
        ['multipart', 'multipart/form-data; boundary=x'],
        ['a look-alike', 'application/json-seq'],
        ['a type with json in a parameter', 'text/plain; x=application/json'],
    ])('a POST, PUT or PATCH sent as %s is refused 415, from the same origin too', async (_, type) => {
        for (const method of ['POST', 'PUT', 'PATCH']) {
            const headers = { 'content-type': type, 'sec-fetch-site': 'same-origin' }
            expect(await refusal(refuseCrossSite(request(method, headers))), method).toEqual([
                415,
                { error: 'json-only' },
            ])
        }
    })

    test('a body-less POST with no content type is refused 415', async () => {
        expect(await refusal(refuseCrossSite(request('POST')))).toEqual([415, { error: 'json-only' }])
    })

    test('application/json with parameters, in any case, passes', async () => {
        for (const type of ['application/json; charset=utf-8', 'Application/JSON', ' application/json ;x=y']) {
            expect(await refusal(refuseCrossSite(request('POST', { 'content-type': type }))), type).toBeNull()
        }
    })

    test('a DELETE needs no content type: a browser preflights it cross-origin whatever it carries', async () => {
        expect(await refusal(refuseCrossSite(request('DELETE', { 'sec-fetch-site': 'same-origin' })))).toBeNull()
    })

    test('a read passes, cross-site included: a link from another site to a page is legitimate', async () => {
        for (const method of ['GET', 'HEAD', 'OPTIONS']) {
            const headers = { 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain' }
            expect(await refusal(refuseCrossSite(request(method, headers))), method).toBeNull()
        }
    })
})

describe('refuseCrossSiteAcceptingForms (a simulated-only route that takes a form)', () => {
    test.each([
        ['a form', 'application/x-www-form-urlencoded'],
        ['multipart', 'multipart/form-data; boundary=x'],
        ['JSON', 'application/json; charset=utf-8'],
    ])('a POST, PUT or PATCH sent as %s from the same origin passes', async (_, type) => {
        for (const method of ['POST', 'PUT', 'PATCH']) {
            const headers = { 'content-type': type, 'sec-fetch-site': 'same-origin' }
            expect(await refusal(refuseCrossSiteAcceptingForms(request(method, headers))), method).toBeNull()
        }
    })

    test.each(['cross-site', 'same-site'])(
        'keeps the cross-site rule: a form with Sec-Fetch-Site %s is 403',
        async (site) => {
            for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                const headers = { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': site }
                expect(await refusal(refuseCrossSiteAcceptingForms(request(method, headers))), method).toEqual([
                    403,
                    { error: 'cross-site' },
                ])
            }
        },
    )

    test.each([
        ['text/plain', 'text/plain;charset=UTF-8'],
        ['a look-alike', 'application/x-www-form-urlencoded-ish'],
        ['no content type', undefined],
    ])('refuses %s with 415', async (_, type) => {
        const headers: Record<string, string> = type === undefined ? {} : { 'content-type': type }
        expect(await refusal(refuseCrossSiteAcceptingForms(request('POST', headers)))).toEqual([
            415,
            { error: 'json-or-form-only' },
        ])
    })

    test('a read passes', async () => {
        const headers = { 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain' }
        expect(await refusal(refuseCrossSiteAcceptingForms(request('GET', headers)))).toBeNull()
    })

    test('a form with no Sec-Fetch-Site passes (the case the relaxation gives up), and a DELETE needs no type', async () => {
        const form = { 'content-type': 'application/x-www-form-urlencoded' }
        expect(await refusal(refuseCrossSiteAcceptingForms(request('POST', form)))).toBeNull()
        expect(await refusal(refuseCrossSiteAcceptingForms(request('DELETE')))).toBeNull()
    })
})

describe('refuseCrossSiteAcceptingForms with siblingsOf (a same-site form navigation from a sibling host)', () => {
    // As `next dev` serves it: `request.url` on the server's bind address, `Host` the host the browser addressed.
    // `publicOrigin` reads the environment, so the cases pin it: no `PUBLIC_ORIGIN`, no `SSSB_EDGE`.
    beforeEach(() => {
        vi.stubEnv('PUBLIC_ORIGIN', undefined)
        vi.stubEnv('SSSB_EDGE', undefined)
    })
    afterEach(() => {
        vi.unstubAllEnvs()
    })
    const BIND = 'http://localhost:3100/api/simulator/gate'
    const SIBLINGS = { siblingsOf: 'pages.localhost' }
    /** A form POST to `page1.pages.localhost:3100`, as a browser sends one from a sibling (`headers` merged over it). */
    function post(headers: Record<string, string | undefined> = {}, url = BIND): Request {
        const base: Record<string, string | undefined> = {
            host: 'page1.pages.localhost:3100',
            'content-type': 'application/x-www-form-urlencoded',
            'sec-fetch-site': 'same-site',
            'sec-fetch-mode': 'navigate',
            origin: 'http://list.pages.localhost:3100',
            ...headers,
        }
        const sent = Object.fromEntries(Object.entries(base).filter((e): e is [string, string] => e[1] !== undefined))
        return new Request(url, { method: 'POST', headers: sent })
    }
    const guard = (request: Request) => refusal(refuseCrossSiteAcceptingForms(request, SIBLINGS))
    const CROSS_SITE = [403, { error: 'cross-site' }]

    test.each([
        ['a sibling Origin', {}],
        ["Origin 'null' (a page that sends no referrer)", { origin: 'null' }],
        ['a sibling Referer beside a sibling Origin', { referer: 'http://list.pages.localhost:3100/items?x=1' }],
        ["a sibling Referer beside Origin 'null'", { origin: 'null', referer: 'http://list.pages.localhost:3100/' }],
        ['multipart', { 'content-type': 'multipart/form-data; boundary=x' }],
    ])('passes %s', async (_, headers) => {
        expect(await guard(post(headers))).toBeNull()
    })

    test.each([
        ['a cross-site post', { 'sec-fetch-site': 'cross-site' }],
        ["a cross-site post with Origin 'null'", { 'sec-fetch-site': 'cross-site', origin: 'null' }],
        ['a same-site post that is not a navigation (a fetch)', { 'sec-fetch-mode': 'cors' }],
        ['a same-site no-cors fetch', { 'sec-fetch-mode': 'no-cors', origin: 'null' }],
        ['a same-site post with no Sec-Fetch-Mode', { 'sec-fetch-mode': undefined }],
        ['an Origin two labels under the parent', { origin: 'http://a.list.pages.localhost:3100' }],
        ['the parent itself as Origin', { origin: 'http://pages.localhost:3100' }],
        ['an Origin under another parent', { origin: 'http://list.example.test:3100' }],
        ['an Origin that only ends in the parent', { origin: 'http://evilpages.localhost:3100' }],
        ['an Origin on another port', { origin: 'http://list.pages.localhost:5173' }],
        ['an Origin on another scheme', { origin: 'https://list.pages.localhost:3100' }],
        ['an Origin with a path', { origin: 'http://list.pages.localhost:3100/x' }],
        ['no Origin at all', { origin: undefined }],
        ['a Referer off the domain', { referer: 'http://other.example.test/' }],
        ["a Referer off the domain beside Origin 'null'", { origin: 'null', referer: 'http://other.example.test/' }],
        ['a Referer on another port', { referer: 'http://list.pages.localhost:8080/' }],
        ['a Referer two labels under the parent', { referer: 'http://a.list.pages.localhost:3100/' }],
        ['a Referer that is not a URL', { referer: 'nonsense' }],
        ['a Referer with user info', { referer: 'http://user@list.pages.localhost:3100/' }],
        // The route's own host: a build served on another domain takes no sibling's post, whatever its literal says.
        ["a route served off the parent, Origin 'null'", { host: 'demo.example.org', origin: 'null' }],
        ['a route served on the parent itself', { host: 'pages.localhost:3100', origin: 'null' }],
        ['a route served two labels under the parent', { host: 'a.page1.pages.localhost:3100', origin: 'null' }],
    ])('refuses %s with 403', async (_, headers) => {
        expect(await guard(post(headers))).toEqual(CROSS_SITE)
    })

    test("with no Host, the route's own host is request.url's", async () => {
        expect(
            await guard(post({ host: undefined }, 'http://page1.pages.localhost:3100/api/simulator/gate')),
        ).toBeNull()
        expect(await guard(post({ host: undefined }))).toEqual(CROSS_SITE)
    })

    test('when publicOrigin cannot say (SSSB_EDGE off Lambda throws), the post is refused', async () => {
        vi.stubEnv('SSSB_EDGE', 'cloudfront')
        vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', undefined)
        expect(await guard(post({ origin: 'null' }))).toEqual(CROSS_SITE)
    })

    test('PUBLIC_ORIGIN under the parent does not vouch for a request addressed to another domain', async () => {
        vi.stubEnv('PUBLIC_ORIGIN', 'http://www.pages.localhost:3100')
        expect(await guard(post({ host: 'app.shared.example.net', origin: 'null' }))).toEqual(CROSS_SITE)
    })

    test("PUBLIC_ORIGIN sets the app's own scheme and port", async () => {
        vi.stubEnv('PUBLIC_ORIGIN', 'http://localhost:4000')
        expect(await guard(post())).toEqual(CROSS_SITE)
        expect(await guard(post({ origin: 'http://list.pages.localhost:4000' }))).toBeNull()
    })

    test('without the option, a sibling navigation is 403 as before', async () => {
        expect(await refusal(refuseCrossSiteAcceptingForms(post()))).toEqual(CROSS_SITE)
    })

    test('same-origin and no Sec-Fetch-Site behave as without the option; the body rule still holds', async () => {
        expect(
            await guard(post({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', origin: undefined })),
        ).toBeNull()
        expect(
            await guard(post({ 'sec-fetch-site': undefined, 'sec-fetch-mode': undefined, origin: undefined })),
        ).toBeNull()
        expect(await guard(post({ 'content-type': 'text/plain' }))).toEqual([415, { error: 'json-or-form-only' }])
    })

    test.each([
        'localhost',
        'com',
        'org',
        'test',
        '*.localhost',
        'Pages.localhost',
        '.localhost',
        'pages.localhost.',
        '127.0.0.1',
        '',
        'a..b',
        '-a.example',
    ])('a parent domain of %j is refused: the call throws (a 500), whatever the request', (siblingsOf) => {
        expect(parentDomainProblem(siblingsOf)).not.toBeNull()
        expect(() => refuseCrossSiteAcceptingForms(post(), { siblingsOf })).toThrow(/siblingsOf/)
    })

    test.each(['pages.localhost', 'pages.example.org', 'app.test'])('a parent domain of %j is accepted', (domain) => {
        expect(parentDomainProblem(domain)).toBeNull()
    })
})
