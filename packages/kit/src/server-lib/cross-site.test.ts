// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { refuseCrossSite } from './cross-site'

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
