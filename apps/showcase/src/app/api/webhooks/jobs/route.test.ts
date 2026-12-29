import { beforeEach, describe, expect, test, vi } from 'vitest'
import { InvalidTransitionError } from '@sssb/kit/core/state-machine'
import { NotFoundError } from '@sssb/kit/ports/errors'
import { jobCompletionToken, WEBHOOK_SECRET_HEADER } from '@sssb/kit/service-auth/webhook'
import { POST } from './route'

// Real mode, so the route's guard (SSSB's withWebhookSecret with jobCompletion) checks each build's token against the
// deployment's WEBHOOK_SECRET: no mock stands between a token and the job it names (safeinsights/sssb#329).
const SECRET = 'the-deployments-webhook-secret'
const h = vi.hoisted(() => ({ record: vi.fn(), notifyJobTerminal: vi.fn(), makeNotifyDeps: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({ db: {}, auth: {}, isSimulated: false }))
vi.mock('@sssb/kit/db/jobs', () => ({ recordWebhookCompletion: h.record }))
// The notification fan-out is mocked away — the route test isolates the completion path, not
// the notify seam (mirrors how the escalation route test mocks enqueueWebhookEvent).
vi.mock('@sssb/kit/server-lib/notify', () => ({ notifyJobTerminal: h.notifyJobTerminal }))
vi.mock('@sssb/kit/server-lib/notify-deps', () => ({ makeNotifyDeps: h.makeNotifyDeps }))

const valid = {
    jobId: 'd0000000-0000-4000-8000-000000000001',
    tenantId: 'e0000000-0000-4000-8000-000000000001',
    status: 'completed' as const,
}

/** The token the runner hands the build started for `valid`'s job. */
const ownToken = () => jobCompletionToken(SECRET, valid)

function post(body: unknown, credential: string = ownToken()): Promise<Response> {
    const request = new Request('http://localhost/api/webhooks/jobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json', [WEBHOOK_SECRET_HEADER]: credential },
        body: JSON.stringify(body),
    })
    return POST(request)
}

beforeEach(() => {
    vi.stubEnv('WEBHOOK_SECRET', SECRET)
    h.record.mockReset()
    h.notifyJobTerminal.mockReset()
    h.makeNotifyDeps.mockReset()
    h.notifyJobTerminal.mockResolvedValue(undefined)
    h.makeNotifyDeps.mockResolvedValue({})
})

describe('POST /api/webhooks/jobs: a completion is bound to the job its build was started for', () => {
    test("a build's own token completes its own job", async () => {
        h.record.mockResolvedValue('applied')

        const response = await post(valid)

        expect(response.status).toBe(200)
        expect(h.record).toHaveBeenCalledWith(
            {},
            expect.objectContaining({ jobId: valid.jobId, tenantId: valid.tenantId }),
        )
    })

    test("a build's token does not complete another job of its tenant", async () => {
        const response = await post({ ...valid, jobId: 'd0000000-0000-4000-8000-000000000002', status: 'failed' })

        expect(response.status).toBe(401)
        expect(await response.json()).toEqual({ error: 'unauthorized' })
        expect(h.record).not.toHaveBeenCalled()
    })

    test("a build's token does not complete a job of another tenant", async () => {
        const other = {
            jobId: 'd0000000-0000-4000-8000-000000000003',
            tenantId: 'e0000000-0000-4000-8000-000000000002',
        }

        // Neither naming the other tenant's job beside its own tenant, nor the other tenant whole.
        expect((await post({ ...valid, tenantId: other.tenantId })).status).toBe(401)
        expect((await post({ ...other, status: 'failed' })).status).toBe(401)
        expect(h.record).not.toHaveBeenCalled()
    })

    test('the shared secret itself, which fires the cron route, completes nothing', async () => {
        expect((await post(valid, SECRET)).status).toBe(401)
        expect(h.record).not.toHaveBeenCalled()
    })

    test('a token minted under another secret, or altered, is refused', async () => {
        expect((await post(valid, jobCompletionToken('a-rotated-secret', valid))).status).toBe(401)
        const [, , mac] = ownToken().split('.')
        expect((await post(valid, `${valid.tenantId}.d0000000-0000-4000-8000-000000000002.${mac}`)).status).toBe(401)
        expect(h.record).not.toHaveBeenCalled()
    })

    test('a missing credential is refused, as is any with WEBHOOK_SECRET unset', async () => {
        const bare = new Request('http://localhost/api/webhooks/jobs', { method: 'POST', body: JSON.stringify(valid) })
        expect((await POST(bare)).status).toBe(401)
        vi.stubEnv('WEBHOOK_SECRET', '')
        expect((await post(valid)).status).toBe(401)
        expect(h.record).not.toHaveBeenCalled()
    })
})

describe('POST /api/webhooks/jobs', () => {
    test('completes a job that made no file, which names no resultKey (#1277)', async () => {
        h.record.mockResolvedValue('applied')

        const response = await post({ jobId: valid.jobId, tenantId: valid.tenantId, status: 'completed' })

        expect(response.status).toBe(200)
        expect(h.record).toHaveBeenCalledWith(
            {},
            expect.objectContaining({ status: 'completed', resultKey: undefined }),
        )
    })

    test("400 on a malformed payload that names the token's job; 401 for one naming none", async () => {
        // A body naming no job names none the token is for: refused before the handler, as any other job is.
        expect((await post({ tenantId: 'e0000000-0000-4000-8000-000000000001', status: 'completed' })).status).toBe(401)
        expect(
            (
                await post({
                    jobId: 'd0000000-0000-4000-8000-000000000001',
                    tenantId: 'e0000000-0000-4000-8000-000000000001',
                    status: 'weird',
                })
            ).status,
        ).toBe(400) // bad status
        expect(
            (
                await post({
                    jobId: 'd0000000-0000-4000-8000-000000000001',
                    tenantId: 'e0000000-0000-4000-8000-000000000001',
                    status: 'completed',
                    resultKey: 5,
                })
            ).status,
        ).toBe(400)
        expect(h.record).not.toHaveBeenCalled()
    })

    test("400 when resultKey escapes the named tenant's namespace", async () => {
        const planted = { ...valid, resultKey: 'exports/other-tenant/j.csv' }
        expect((await post(planted)).status).toBe(400)
        expect(h.record).not.toHaveBeenCalled()
    })

    test('200 { idempotent: false } when the completion is newly applied', async () => {
        h.record.mockResolvedValue('applied')

        const response = await post({ ...valid, resultKey: 'exports/e0000000-0000-4000-8000-000000000001/x.csv' })

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true, idempotent: false })
        expect(h.record).toHaveBeenCalledWith(
            {},
            {
                tenantId: 'e0000000-0000-4000-8000-000000000001',
                jobId: 'd0000000-0000-4000-8000-000000000001',
                status: 'completed',
                resultKey: 'exports/e0000000-0000-4000-8000-000000000001/x.csv',
                error: undefined,
            },
        )
    })

    test('200 { idempotent: true } on a redelivery', async () => {
        h.record.mockResolvedValue('idempotent')

        const response = await post(valid)

        expect(await response.json()).toEqual({ ok: true, idempotent: true })
    })

    test('404 for an unknown job', async () => {
        h.record.mockRejectedValue(new NotFoundError())

        expect((await post(valid)).status).toBe(404)
    })

    test('409 with from/to on an illegal transition', async () => {
        h.record.mockRejectedValue(new InvalidTransitionError('completed', 'failed'))

        const response = await post({ ...valid, status: 'failed' })

        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'invalid-transition', from: 'completed', to: 'failed' })
    })
})

describe('ids that cannot be rows, or a malformed body', () => {
    test('a body that does not parse names no job: the opaque 401', async () => {
        const request = new Request('http://localhost/api/webhooks/jobs', {
            method: 'POST',
            headers: { [WEBHOOK_SECRET_HEADER]: ownToken() },
            body: '{',
        })
        expect((await POST(request)).status).toBe(401)
    })

    test('a job id or tenant id that is not a uuid is the documented 404 for an unknown job, never a 500', async () => {
        // Ids no runner mints a token for; a token for them anyway shows the uuid check, not the binding, answers.
        const jobX = { tenantId: valid.tenantId, jobId: 'x' }
        const tenantY = { tenantId: 'y', jobId: valid.jobId }
        expect((await post({ ...valid, ...jobX }, jobCompletionToken(SECRET, jobX))).status).toBe(404)
        expect((await post({ ...valid, ...tenantY }, jobCompletionToken(SECRET, tenantY))).status).toBe(404)
        expect(h.record).not.toHaveBeenCalled()
    })
})
