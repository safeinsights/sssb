// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetProcessState } from '../core/process-state'

const URL_ = 'http://localhost:3100/api/dockets/7'
let warn: ReturnType<typeof vi.spyOn>

/** The module over empty process state, since it takes its set of logged paths when it loads. */
async function refuse(request: Request): Promise<Response | null> {
    return (await import('./delete-body')).refuseDeleteWithBody(request)
}

/**
 * A request as Next hands it to the proxy: its body a stream whatever the client sent, an empty one where it sent none,
 * and only the headers a client's own framing gives it. Node's `Request` adds no `Content-Length` of its own.
 */
function received(method: string, headers: Record<string, string>, sent = ''): NextRequest {
    const body = new Blob([sent]).stream()
    return new NextRequest(URL_, { method, headers, body, duplex: 'half' } as ConstructorParameters<
        typeof NextRequest
    >[1])
}

beforeEach(() => {
    forgetProcessState()
    vi.resetModules()
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
    vi.restoreAllMocks()
})

describe('refuseDeleteWithBody', () => {
    it.each<[string, Record<string, string>]>([
        ['a Content-Length above zero', { 'content-length': '7' }],
        ['a chunked body', { 'transfer-encoding': 'chunked' }],
    ])('refuses a DELETE with %s, and the answer and the log name the fix', async (_, headers) => {
        const refused = await refuse(received('DELETE', headers, '{"a":1}'))
        expect(refused?.status).toBe(400)
        expect(await refused?.json()).toEqual({
            error: 'delete-with-body',
            message: expect.stringContaining('Name what is deleted in the path or the query string'),
        })
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/DELETE "\/api\/dockets\/7".*path or the query/))
    })

    it.each<[string, Record<string, string>]>([
        ['no framing header, as a browser sends it', {}],
        ['a content type and no body', { 'content-type': 'application/json' }],
        ['a Content-Length of zero', { 'content-length': '0' }],
        ['a chunked body that is empty', { 'transfer-encoding': 'chunked' }],
    ])('lets a DELETE without a body through: %s', async (_, headers) => {
        const request = received('DELETE', headers)
        expect(request.body, 'Next hands a stream over for a DELETE without a body too').not.toBeNull()
        expect(await refuse(request)).toBeNull()
        expect(warn).not.toHaveBeenCalled()
    })

    it.each(['POST', 'PUT', 'PATCH'])('lets a %s with a body through, its body unread', async (method) => {
        const request = received(method, { 'content-length': '7' }, '{"a":1}')
        expect(await refuse(request)).toBeNull()
        expect(await request.json()).toEqual({ a: 1 })
    })

    it('logs a path once, however often it is called, and stops at a hundred paths', async () => {
        const at = (path: string) =>
            new NextRequest(`http://localhost:3100${path}`, { method: 'DELETE', headers: { 'content-length': '7' } })
        for (let i = 0; i < 3; i += 1) expect((await refuse(at('/api/dockets/7')))?.status).toBe(400)
        expect(warn).toHaveBeenCalledTimes(1)
        for (let i = 0; i < 150; i += 1) expect((await refuse(at(`/api/dockets/n${i}`)))?.status).toBe(400)
        expect(warn).toHaveBeenCalledTimes(100)
    })
})
