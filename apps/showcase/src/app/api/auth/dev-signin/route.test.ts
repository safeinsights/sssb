import { beforeEach, describe, expect, test, vi } from 'vitest'
import { POST } from './route'

const h = vi.hoisted(() => ({ devSignIn: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({ isSimulated: true }))
vi.mock('@sssb/kit/adapters/fake/auth', () => ({ devSignIn: h.devSignIn }))

function send(body: unknown, contentType = 'application/json'): Promise<Response> {
    return POST(
        new Request('http://localhost/api/auth/dev-signin', {
            method: 'POST',
            headers: { 'content-type': contentType },
            body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
    )
}

beforeEach(() => {
    h.devSignIn.mockReset()
    h.devSignIn.mockResolvedValue({ status: 'complete' })
})

describe('POST /api/auth/dev-signin (simulated mode)', () => {
    test('signs in on a JSON request', async () => {
        const response = await send({ personId: 'person-admin' })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true })
        expect(h.devSignIn).toHaveBeenCalledWith('person-admin')
    })

    test.each(['text/plain', 'application/x-www-form-urlencoded'])(
        'answers 415 to %s, which another origin can send without a preflight, and signs no one in',
        async (contentType) => {
            const response = await send({ personId: 'person-admin' }, contentType)
            expect(response.status).toBe(415)
            expect(h.devSignIn).not.toHaveBeenCalled()
        },
    )
})

describe('POST /api/auth/dev-signin, a person with a second factor', () => {
    test('answers 401 with the factors when a code is needed, so a picker without the step shows a refusal', async () => {
        h.devSignIn.mockResolvedValue({ status: 'needs-second-factor', factors: ['authenticator', 'backup'] })
        const response = await send({ personId: 'person-admin' })
        expect(response.status).toBe(401)
        expect(await response.json()).toEqual({ status: 'needs-second-factor', factors: ['authenticator', 'backup'] })
    })

    test('passes the code and its kind through', async () => {
        await send({ personId: 'person-admin', code: 'abcde-fghjk', kind: 'backup' })
        expect(h.devSignIn).toHaveBeenCalledWith('person-admin', { code: 'abcde-fghjk', kind: 'backup' })
        await send({ personId: 'person-admin', code: '123456' })
        expect(h.devSignIn).toHaveBeenLastCalledWith('person-admin', { code: '123456' })
    })

    test('answers a refused code with 401, and too many wrong codes with 429', async () => {
        h.devSignIn.mockResolvedValue({ status: 'refused', reason: 'invalid-code' })
        const refused = await send({ personId: 'person-admin', code: '000000' })
        expect(refused.status).toBe(401)
        expect(await refused.json()).toEqual({ status: 'refused', reason: 'invalid-code' })
        h.devSignIn.mockResolvedValue({ status: 'refused', reason: 'too-many-attempts' })
        expect((await send({ personId: 'person-admin', code: '000000' })).status).toBe(429)
    })
})

describe('POST /api/auth/dev-signin, a JSON request with a bad body', () => {
    test.each([
        ['{'],
        ['null'],
        [JSON.stringify({ personId: 5 })],
        [JSON.stringify({ personId: 'person-admin', code: 123456 })],
        [JSON.stringify({ personId: 'person-admin', code: '' })],
        [JSON.stringify({ personId: 'person-admin', code: 'x'.repeat(65) })],
        [JSON.stringify({ personId: 'person-admin', code: '123456', kind: 'phone' })],
        [JSON.stringify({ personId: 'person-admin', kind: 'backup' })],
    ])('400, never a 500, for %s', async (body) => {
        const response = await send(body)
        expect(response.status).toBe(400)
        expect(h.devSignIn).not.toHaveBeenCalled()
    })
})
