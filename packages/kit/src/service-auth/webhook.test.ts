import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { devWebhookSecret } from '../adapters/fake/service-auth'
import { AuthRequiredError } from '../ports/errors'
import { jobCompletionToken } from './job-completion'
import { verifyJobCompletionCaller, verifyWebhookCaller, withWebhookSecret } from './webhook'

// isSimulated is the one thing from '../adapters/index' webhook.ts touches — mock it (real import trips
// server-only in a test env) and make it mutable so the env-secret branch is exercisable too.
const state = vi.hoisted(() => ({ fake: true }))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return state.fake
    },
}))

const tmp = makeTestTmpDir('app-webhook-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(() => {
    state.fake = true
    delete process.env['WEBHOOK_SECRET']
})

function req(secret?: string, scheme = 'Bearer'): Request {
    const headers: Record<string, string> = {}
    if (secret !== undefined) headers['authorization'] = `${scheme} ${secret}`
    return new Request('http://localhost/api/webhooks/jobs', { method: 'POST', headers })
}

describe('verifyWebhookCaller (simulated mode)', () => {
    test('the dev secret passes', () => {
        expect(() => verifyWebhookCaller(req(devWebhookSecret()))).not.toThrow()
    })
    test('a wrong secret of equal-ish length is rejected', () => {
        const wrong = 'f'.repeat(devWebhookSecret().length)
        expect(() => verifyWebhookCaller(req(wrong))).toThrow(AuthRequiredError)
    })
    test('a length-mismatched secret is rejected (no timingSafeEqual throw)', () => {
        expect(() => verifyWebhookCaller(req('short'))).toThrow(AuthRequiredError)
    })
    test('a missing header is rejected', () => {
        expect(() => verifyWebhookCaller(req())).toThrow(AuthRequiredError)
    })
    test('a non-Bearer scheme is rejected', () => {
        expect(() => verifyWebhookCaller(req(devWebhookSecret(), 'Basic'))).toThrow(AuthRequiredError)
    })
})

describe('verifyWebhookCaller: the secret in its own header', () => {
    // Behind a deployment's CloudFront, `Authorization` reaches the server as CloudFront's own SigV4 signature.
    const SIGNED = 'AWS4-HMAC-SHA256 Credential=AKIA/20261119/us-east-1/lambda/aws4_request, Signature=abc'
    const via = (headers: Record<string, string>) =>
        new Request('http://localhost/api/webhooks/cron', { method: 'POST', headers })

    test('x-sssb-webhook-secret passes, beside a SigV4 Authorization header', async () => {
        const { WEBHOOK_SECRET_HEADER } = await import('./webhook')
        expect(WEBHOOK_SECRET_HEADER).toBe('x-sssb-webhook-secret')
        expect(() =>
            verifyWebhookCaller(via({ [WEBHOOK_SECRET_HEADER]: devWebhookSecret(), authorization: SIGNED })),
        ).not.toThrow()
    })
    test('the header wins: a wrong or empty one is refused even beside the right Bearer', async () => {
        const { WEBHOOK_SECRET_HEADER } = await import('./webhook')
        const bearer = `Bearer ${devWebhookSecret()}`
        expect(() => verifyWebhookCaller(via({ [WEBHOOK_SECRET_HEADER]: 'wrong', authorization: bearer }))).toThrow(
            AuthRequiredError,
        )
        expect(() => verifyWebhookCaller(via({ [WEBHOOK_SECRET_HEADER]: '', authorization: bearer }))).toThrow(
            AuthRequiredError,
        )
    })
    test('a SigV4 Authorization header alone is refused', () => {
        expect(() => verifyWebhookCaller(via({ authorization: SIGNED }))).toThrow(AuthRequiredError)
    })
})

describe('verifyWebhookCaller (real mode, env secret)', () => {
    test('the configured WEBHOOK_SECRET passes', () => {
        state.fake = false
        process.env['WEBHOOK_SECRET'] = 'env-secret-abcdef0123456789'
        expect(() => verifyWebhookCaller(req('env-secret-abcdef0123456789'))).not.toThrow()
    })
    test('a wrong secret is rejected in real mode', () => {
        state.fake = false
        process.env['WEBHOOK_SECRET'] = 'env-secret-abcdef0123456789'
        expect(() => verifyWebhookCaller(req('nope'))).toThrow(AuthRequiredError)
    })
    test('no configured secret rejects everything', () => {
        state.fake = false
        delete process.env['WEBHOOK_SECRET']
        expect(() => verifyWebhookCaller(req('anything'))).toThrow(AuthRequiredError)
    })
})

describe('verifyJobCompletionCaller: a completion is bound to its job (safeinsights/sssb#329)', () => {
    const job = { tenantId: '00000000-0000-4000-8000-0000000000aa', jobId: '00000000-0000-4000-8000-0000000000bb' }
    const via = (credential: string) =>
        new Request('http://localhost/api/webhooks/jobs', {
            method: 'POST',
            headers: { 'x-sssb-webhook-secret': credential },
        })

    test('a token minted under the dev secret names its job (simulated mode)', () => {
        expect(verifyJobCompletionCaller(via(jobCompletionToken(devWebhookSecret(), job)))).toEqual(job)
    })
    test('a token minted under WEBHOOK_SECRET names its job (real mode), in Authorization too', () => {
        state.fake = false
        process.env['WEBHOOK_SECRET'] = 'real-secret'
        const token = jobCompletionToken('real-secret', job)
        expect(verifyJobCompletionCaller(via(token))).toEqual(job)
        const bearer = new Request('http://localhost/api/webhooks/jobs', {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        })
        expect(verifyJobCompletionCaller(bearer)).toEqual(job)
    })
    test('the shared secret itself, which the cron route takes, is refused', () => {
        expect(() => verifyJobCompletionCaller(via(devWebhookSecret()))).toThrow(AuthRequiredError)
        state.fake = false
        process.env['WEBHOOK_SECRET'] = 'real-secret'
        expect(() => verifyJobCompletionCaller(via('real-secret'))).toThrow(AuthRequiredError)
    })
    test('a token minted under another secret (a rotated one) is refused', () => {
        expect(() => verifyJobCompletionCaller(via(jobCompletionToken('some-other-secret', job)))).toThrow(
            AuthRequiredError,
        )
    })
    test("a token whose ids were swapped for another job's is refused", () => {
        const [, , mac] = jobCompletionToken(devWebhookSecret(), job).split('.')
        const other = `${job.tenantId}.00000000-0000-4000-8000-0000000000cc.${mac}`
        expect(() => verifyJobCompletionCaller(via(other))).toThrow(AuthRequiredError)
        const otherTenant = `00000000-0000-4000-8000-0000000000dd.${job.jobId}.${mac}`
        expect(() => verifyJobCompletionCaller(via(otherTenant))).toThrow(AuthRequiredError)
    })
    test('a malformed or missing credential, or an unset secret in real mode, is refused', () => {
        const token = jobCompletionToken(devWebhookSecret(), job)
        for (const bad of ['', 'a.b', `${token}.x`, `${token}x`, `${token.slice(0, -1)}=`]) {
            expect(() => verifyJobCompletionCaller(via(bad)), bad).toThrow(AuthRequiredError)
        }
        expect(() => verifyJobCompletionCaller(new Request('http://localhost/', { method: 'POST' }))).toThrow(
            AuthRequiredError,
        )
        state.fake = false
        expect(() => verifyJobCompletionCaller(via(jobCompletionToken('', job)))).toThrow(AuthRequiredError)
    })
})

describe('withWebhookSecret', () => {
    test('answers a request with no secret, a wrong one or a malformed header with an opaque 401, and never calls the handler', async () => {
        let calls = 0
        const guarded = withWebhookSecret(async () => {
            calls += 1
            return Response.json({ ok: true })
        })
        const wrong = 'f'.repeat(devWebhookSecret().length)

        for (const request of [req(), req(wrong), req(devWebhookSecret(), 'Basic')]) {
            const response = await guarded(request)
            expect(response.status).toBe(401)
            expect(await response.json()).toEqual({ error: 'unauthorized' })
        }
        expect(calls).toBe(0)
    })

    test('runs the handler, and returns its response, for the shared secret', async () => {
        const seen: Request[] = []
        const guarded = withWebhookSecret(async (request) => {
            seen.push(request)
            return Response.json({ ok: true, ran: 1 }, { status: 202 })
        })
        const request = req(devWebhookSecret())

        const response = await guarded(request)

        expect(response.status).toBe(202)
        expect(await response.json()).toEqual({ ok: true, ran: 1 })
        expect(seen).toEqual([request])
    })

    test("an error the handler throws is the handler's own: it propagates and is never turned into a 401", async () => {
        const guarded = withWebhookSecret(async () => {
            throw new Error('the handler broke')
        })
        await expect(guarded(req(devWebhookSecret()))).rejects.toThrow('the handler broke')
    })

    test('a first request with the WRONG secret still creates the per-checkout dev secret, so a developer can read it', async () => {
        // docs/adopting-reference.md ("The scheduled tick") tells a developer to POST once, then read the file: pin that it holds.
        const { existsSync, rmSync } = await import('node:fs')
        const path = await import('node:path')
        const file = path.join(tmp, 'auth', 'webhook-secret')
        rmSync(file, { force: true }) // earlier tests in this file already created it
        expect(existsSync(file)).toBe(false)
        const guarded = withWebhookSecret(async () => Response.json({ ok: true }))

        expect((await guarded(req('x'))).status).toBe(401)

        expect(existsSync(file)).toBe(true)
    })

    test('real mode checks WEBHOOK_SECRET, and an unset one never authorizes', async () => {
        state.fake = false
        const guarded = withWebhookSecret(async () => Response.json({ ok: true }))
        expect((await guarded(req('anything'))).status).toBe(401)
        process.env['WEBHOOK_SECRET'] = 'real-secret-value'
        expect((await guarded(req('real-secret-value'))).status).toBe(200)
        expect((await guarded(req(devWebhookSecret()))).status).toBe(401)
    })
})

describe('withWebhookSecret: the secret under a name of the app’s own', () => {
    afterEach(() => {
        delete process.env['PARTNER_HOOK_SECRET']
    })

    test('real mode reads the named variable, and WEBHOOK_SECRET no longer opens that route', async () => {
        state.fake = false
        process.env['WEBHOOK_SECRET'] = 'default-secret-value'
        process.env['PARTNER_HOOK_SECRET'] = 'partner-secret-value'
        const guarded = withWebhookSecret(async () => Response.json({ ok: true }), { secretEnv: 'PARTNER_HOOK_SECRET' })
        expect((await guarded(req('partner-secret-value'))).status).toBe(200)
        expect((await guarded(req('default-secret-value'))).status).toBe(401)
    })

    test('an unset or empty named variable never authorizes', async () => {
        state.fake = false
        process.env['WEBHOOK_SECRET'] = 'default-secret-value'
        const guarded = withWebhookSecret(async () => Response.json({ ok: true }), { secretEnv: 'PARTNER_HOOK_SECRET' })
        expect((await guarded(req('default-secret-value'))).status).toBe(401)
        process.env['PARTNER_HOOK_SECRET'] = ''
        expect((await guarded(req(''))).status).toBe(401)
    })

    test('no options, or an explicit default, is still WEBHOOK_SECRET', () => {
        state.fake = false
        process.env['WEBHOOK_SECRET'] = 'default-secret-value'
        expect(() => verifyWebhookCaller(req('default-secret-value'))).not.toThrow()
        expect(() => verifyWebhookCaller(req('default-secret-value'), {})).not.toThrow()
        expect(() => verifyWebhookCaller(req('default-secret-value'), { secretEnv: 'WEBHOOK_SECRET' })).not.toThrow()
    })

    test('simulated mode keeps the dev secret whatever the name', async () => {
        process.env['PARTNER_HOOK_SECRET'] = 'partner-secret-value'
        const guarded = withWebhookSecret(async () => Response.json({ ok: true }), { secretEnv: 'PARTNER_HOOK_SECRET' })
        expect((await guarded(req(devWebhookSecret()))).status).toBe(200)
        expect((await guarded(req('partner-secret-value'))).status).toBe(401)
    })

    test.each(['', 'partner_secret', 'PARTNER-SECRET', '1SECRET', 'NEXT_PUBLIC_PARTNER_SECRET'])(
        'a name that is not a server-only variable (%j) throws when the route is built, not per request',
        (name) => {
            const handler = async () => Response.json({ ok: true })
            expect(() => withWebhookSecret(handler, { secretEnv: name })).toThrow(TypeError)
            expect(() => verifyWebhookCaller(req(devWebhookSecret()), { secretEnv: name })).toThrow(TypeError)
        },
    )
})
