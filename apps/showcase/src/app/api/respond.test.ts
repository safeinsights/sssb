// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the guard reads.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseUnavailableError, LlmUnavailableError, NotFoundError } from '@sssb/kit/ports/errors'
import { mapPortErrors, withPortErrors } from './respond'

afterEach(() => void vi.restoreAllMocks())

const jsonPost = { 'content-type': 'application/json' }

function request(method: string, headers: Record<string, string> = {}): Request {
    return new Request(
        'http://localhost/api/things',
        method === 'GET' ? { method, headers } : { method, headers, body: '{}' },
    )
}

describe('withPortErrors: the cross-site guard', () => {
    const ran = async (req: Request) => {
        const fn = vi.fn(async () => Response.json({ ok: true }))
        const response = await withPortErrors(req, fn)
        return { response, fn }
    }

    it.each([
        ['no Sec-Fetch-Site (a machine caller, an older browser)', 'POST', jsonPost],
        ['same-origin', 'POST', { ...jsonPost, 'sec-fetch-site': 'same-origin' }],
        ['none (a typed address)', 'POST', { ...jsonPost, 'sec-fetch-site': 'none' }],
        ['a JSON type with a charset', 'POST', { 'content-type': 'application/json; charset=utf-8' }],
        ['a DELETE with no content type, same-origin', 'DELETE', { 'sec-fetch-site': 'same-origin' }],
        ['a GET from another site (a read changes nothing)', 'GET', { 'sec-fetch-site': 'cross-site' }],
    ])('runs the handler for %s', async (_name, method, headers) => {
        const { response, fn } = await ran(request(method, headers))
        expect(response.status).toBe(200)
        expect(fn).toHaveBeenCalledOnce()
    })

    it.each([
        ['cross-site', 'POST', { ...jsonPost, 'sec-fetch-site': 'cross-site' }, 403, 'cross-site'],
        ['same-site', 'POST', { ...jsonPost, 'sec-fetch-site': 'same-site' }, 403, 'cross-site'],
        ['a DELETE from another site', 'DELETE', { 'sec-fetch-site': 'cross-site' }, 403, 'cross-site'],
        [
            'text/plain from the same origin',
            'POST',
            { 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' },
            415,
            'json-only',
        ],
        ['a POST with no content type', 'POST', {}, 415, 'json-only'],
    ])('refuses %s without running the handler', async (_name, method, headers, status, error) => {
        const { response, fn } = await ran(request(method, headers))
        expect(response.status).toBe(status)
        expect(await response.json()).toEqual({ error })
        expect(fn).not.toHaveBeenCalled()
    })
})

describe('withPortErrors', () => {
    it('answers a database that is waking up with a 503 to ask again, logged, and no detail of it', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const response = await withPortErrors(request('GET'), () =>
            Promise.reject(new DatabaseUnavailableError('resuming', 'instance db-1 is resuming')),
        )
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toEqual({ error: 'database-unavailable', reason: 'resuming' })
        expect(warn).toHaveBeenCalledWith('database unavailable (resuming): instance db-1 is resuming')
    })

    it('answers a model provider that is unavailable with a 503 to ask again, logged, and no detail of it', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const response = await withPortErrors(request('GET'), () =>
            Promise.reject(
                new LlmUnavailableError('rate-limited', 'llm rate-limited (HTTP 429)', { retryAfterSeconds: 7 }),
            ),
        )
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('7')
        expect(await response.json()).toEqual({ error: 'llm-unavailable', reason: 'rate-limited' })
        expect(warn).toHaveBeenCalledWith('llm unavailable (rate-limited): llm rate-limited (HTTP 429)')
    })
})

describe('mapPortErrors: the machine wrappers', () => {
    it('maps errors without the guard, so a form POST with no Sec-Fetch-Site (Mailgun) still runs', async () => {
        const form = new Request('http://localhost/api/webhooks/email', {
            method: 'POST',
            body: new FormData(),
        })
        const response = await mapPortErrors(async () => Response.json({ ok: true }))
        expect(form.headers.get('content-type')).toMatch(/^multipart\/form-data/)
        expect(response.status).toBe(200)
        const mapped = await mapPortErrors(() => Promise.reject(new NotFoundError()))
        expect(mapped.status).toBe(404)
    })
})
