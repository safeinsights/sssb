import { timingSafeEqual } from 'node:crypto'
import { isSimulated } from '../adapters/index'
import { devWebhookSecret } from '../adapters/fake/service-auth'
import { AuthRequiredError } from '../ports/errors'
import { presentedCredential } from './credential'
import { type JobCompletionTarget, readJobCompletionToken } from './job-completion'
import { serverSecretEnvName } from './secret-env'

/** Mints the per-job token `withWebhookSecret(…, { jobCompletion: true })` takes, for a runner or a simulated build of an app's own. */
export { jobCompletionToken } from './job-completion'

/**
 * The header a webhook caller sends the shared secret in: `x-sssb-webhook-secret: <secret>`. Send this one, not
 * `Authorization`, through a deployment's public host: CloudFront replaces `Authorization` with its own signature on
 * the way to the server (./credential.ts). `Authorization: Bearer <secret>` is still accepted when this is absent.
 */
export const WEBHOOK_SECRET_HEADER = 'x-sssb-webhook-secret'

/** The environment variable real mode reads the shared secret from when a caller names none. */
const DEFAULT_WEBHOOK_SECRET_ENV = 'WEBHOOK_SECRET'

export interface WebhookSecretOptions {
    /**
     * The environment variable that holds the shared secret in real mode, for a route whose sender already has a
     * secret deployed under another name. Defaults to `WEBHOOK_SECRET` (DEFAULT_WEBHOOK_SECRET_ENV), the one the
     * framework's own routes use and every real deployment must set. A name of your own is yours to set in the
     * deployment: SSSB's real-environment checks (`assertRealEnv`, `sssb check-real-env`) know only the default.
     * Simulated mode ignores it and uses the per-checkout dev secret, as it does for the default.
     */
    secretEnv?: string
    /**
     * The route is a job-completion webhook (/api/webhooks/jobs, a CodeBuild build's final POST): the caller presents
     * its job's completion token, not the shared secret, and the body must name that job
     * (`verifyJobCompletionCaller`, safeinsights/sssb#329). The token is derived from `WEBHOOK_SECRET`, so it cannot be
     * combined with `secretEnv`.
     */
    jobCompletion?: boolean
}

/** The env var a caller's options name, checked (./secret-env.ts). */
function webhookSecretEnv(options?: WebhookSecretOptions): string {
    return serverSecretEnvName(options?.secretEnv ?? DEFAULT_WEBHOOK_SECRET_ENV, 'secretEnv')
}

/**
 * The shared secret an inbound webhook must present. Simulated mode uses the lazily-generated
 * per-checkout dev secret (statically imported behind isSimulated — the /api/auth/dev-signin
 * precedent for pulling a fake-only helper into shared glue); real mode uses the named environment variable,
 * WEBHOOK_SECRET by default (a cutover row). Null when real mode has no secret configured → auth always fails.
 */
function expectedSecret(envName: string): string | null {
    return isSimulated ? devWebhookSecret() : (process.env[envName] ?? null)
}

/**
 * Verifies an inbound webhook's shared secret, read from `x-sssb-webhook-secret` or else `Authorization: Bearer`
 * (./credential.ts), in constant time. A missing credential, an unset expected secret, or any mismatch throws the
 * same opaque AuthRequiredError. timingSafeEqual
 * requires equal-length buffers, so a length mismatch is short-circuited to a non-match rather than
 * allowed to throw — the comparison itself never leaks length via timing. `options.secretEnv` names the variable
 * real mode reads (WebhookSecretOptions); a name that is not a server-only variable's throws a TypeError.
 */
export function verifyWebhookCaller(request: Request, options?: WebhookSecretOptions): void {
    const envName = webhookSecretEnv(options)
    const credential = presentedCredential(request, WEBHOOK_SECRET_HEADER)
    if (!credential) throw new AuthRequiredError()
    const presented = Buffer.from(credential)

    const expected = expectedSecret(envName)
    if (!expected) throw new AuthRequiredError()
    const expectedBuf = Buffer.from(expected)

    if (presented.length !== expectedBuf.length || !timingSafeEqual(presented, expectedBuf)) {
        throw new AuthRequiredError()
    }
}

/**
 * Verifies a job-completion webhook's caller (/api/webhooks/jobs, a CodeBuild build's final POST) and returns the one
 * job it may report the end of (safeinsights/sssb#329). The credential, read as `verifyWebhookCaller` reads one, is the
 * per-job token the runner handed the build (./job-completion.ts), checked against a key derived from the shared
 * webhook secret: `WEBHOOK_SECRET` in real mode, the per-checkout dev secret in simulated mode. The shared secret
 * itself is no such token, so the cron route's credential is refused here. The JSON body (read from a clone, so the
 * handler still reads the request) must name exactly that job, as string `jobId` and `tenantId`: a body naming any
 * other job, or none, is refused too. Each refusal (a missing, malformed or wrong token, an unset secret, a body that
 * names another job or does not parse) throws the same opaque AuthRequiredError.
 *
 * Not exported: it signals by rejecting, so a caller that forgot to `await` it would let every request through. The
 * one way to use it is `withWebhookSecret(handler, { jobCompletion: true })`, which awaits it.
 */
async function verifyJobCompletionCaller(request: Request): Promise<JobCompletionTarget> {
    const credential = presentedCredential(request, WEBHOOK_SECRET_HEADER)
    if (!credential) throw new AuthRequiredError()
    const secret = expectedSecret(DEFAULT_WEBHOOK_SECRET_ENV)
    if (!secret) throw new AuthRequiredError()
    const target = readJobCompletionToken(secret, credential)
    if (!target) throw new AuthRequiredError()
    let body: unknown
    try {
        body = await request.clone().json()
    } catch {
        throw new AuthRequiredError()
    }
    const named = (body ?? {}) as { jobId?: unknown; tenantId?: unknown }
    if (typeof body !== 'object' || named.jobId !== target.jobId || named.tenantId !== target.tenantId) {
        throw new AuthRequiredError()
    }
    return target
}

/**
 * Route guard for an inbound machine webhook: runs `handler` only for a request that presents the shared
 * secret (`verifyWebhookCaller`), and answers anything else with the same opaque 401 `{ error: 'unauthorized' }`
 * BEFORE the handler is called. Any other error is the handler's own and propagates.
 *
 * A route under `webhooks/` is exempt from the per-actor `authorize(...)` scan because a machine caller is not a
 * user session, and the scan accepts that on one condition: the handler must be a call to `withWebhookSecret(` (or
 * another wrapper the exemption names, `withMailgunSignature(` or `withStandardWebhookSignature(`) by name. So an app's route is `export const POST = withWebhookSecret(...)`, never a
 * bare re-export of a handler that checks the secret somewhere out of the scan's sight. An app that wants port
 * errors mapped (a 409 for a lost state-machine race, say) wraps its own mapper inside, or uses its own guard
 * of the same name; this one deliberately maps nothing. `options.secretEnv` names the variable real mode reads the
 * secret from (WebhookSecretOptions), `WEBHOOK_SECRET` when absent. `options.jobCompletion` makes it the
 * job-completion webhook's guard instead: the caller presents its job's completion token, and the body must name that
 * job (`verifyJobCompletionCaller`).
 */
export function withWebhookSecret(
    handler: (request: Request) => Promise<Response>,
    options?: WebhookSecretOptions,
): (request: Request) => Promise<Response> {
    // Checked here, when the route module loads, so a mistyped name fails at once and on every request, rather than
    // as a 401 that looks like a wrong secret.
    const secretOptions = { secretEnv: webhookSecretEnv(options) }
    const jobCompletion = options?.jobCompletion === true
    if (jobCompletion && options?.secretEnv !== undefined) {
        throw new TypeError(
            'withWebhookSecret: jobCompletion takes no secretEnv (its tokens derive from WEBHOOK_SECRET)',
        )
    }
    return async (request) => {
        try {
            if (jobCompletion) await verifyJobCompletionCaller(request)
            else verifyWebhookCaller(request, secretOptions)
        } catch (error) {
            if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
            throw error
        }
        return handler(request)
    }
}
