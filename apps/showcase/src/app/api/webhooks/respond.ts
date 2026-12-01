import { AuthRequiredError } from '@sssb/kit/ports/errors'
import { forgetMailgunToken, verifyMailgunWebhook } from '@sssb/kit/service-auth/mailgun'
import { verifyWebhookCaller } from '@sssb/kit/service-auth/webhook'
import { withPortErrors } from '../respond'

/**
 * Wraps an inbound-webhook route handler. Checks the caller's credential on the FIRST line — a
 * missing/wrong one is an opaque 401 `{ error: 'unauthorized' }` — then runs the handler inside
 * withPortErrors, whose InvalidTransitionError → 409 mapping means a webhook redelivery racing a
 * state change surfaces as a 409, not a 500.
 *
 * The credential is the shared webhook secret (`verifyWebhookCaller`) unless the route names another check as
 * `verify`, whose result the handler gets as `caller`: the jobs webhook passes `verifyJobCompletionCaller`, so a
 * build's per-job token, and that the body names its job, are checked here (safeinsights/sssb#329).
 *
 * Like /api/service/*, these routes ship in REAL builds; never add `export const runtime = 'edge'`
 * (node:crypto for the constant-time secret compare).
 */
export function withWebhookSecret<P = Record<string, string>, C = void>(
    handler: (ctx: { request: Request; params: P; caller: C }) => Promise<Response>,
    verify: (request: Request) => C | Promise<C> = verifyWebhookCaller as (request: Request) => C,
): (request: Request, context: { params: Promise<P> }) => Promise<Response> {
    return async (request, context) => {
        let caller: C
        try {
            caller = await verify(request)
        } catch (error) {
            if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
            throw error
        }
        const params = (await context?.params) as P
        // withPortErrors already maps InvalidTransitionError → the 409 body described above.
        return withPortErrors(() => handler({ request, params, caller }))
    }
}

/**
 * Wraps the Mailgun INBOUND webhook route. Mailgun POSTs `multipart/form-data` and signs the
 * request as HMAC-SHA256(signingKey, `${timestamp}${token}`); this reads the form ONCE, verifies the
 * signature + freshness + single-use token (verifyMailgunWebhook), then hands the parsed FormData to the
 * handler. A missing/invalid signature is the same opaque 401 as the shared-secret path; an unparseable body is
 * a 400. When the handler then throws or answers 5xx, the token is forgotten (forgetMailgunToken), so
 * Mailgun's retry of the unprocessed message is processed rather than refused as a replay. Sits under the `webhooks/` authorize()-exemption (a machine caller, not a user session — the
 * exemption's mustMatch accepts this wrapper as well as withWebhookSecret). Ships in REAL builds; keep
 * the node runtime upstream for consistency with the shared-secret wrapper (the Mailgun compare itself is the
 * pure-TS timingSafeHexEqual from core, not node:crypto).
 */
export function withMailgunSignature(
    handler: (ctx: { form: FormData; request: Request }) => Promise<Response>,
): (request: Request) => Promise<Response> {
    return async (request) => {
        return withPortErrors(async () => {
            let form: FormData
            try {
                form = await request.formData()
            } catch {
                return Response.json({ error: 'invalid-payload' }, { status: 400 })
            }
            const token = String(form.get('token') ?? '')
            try {
                verifyMailgunWebhook({
                    timestamp: String(form.get('timestamp') ?? ''),
                    token,
                    signature: String(form.get('signature') ?? ''),
                })
            } catch (error) {
                if (error instanceof AuthRequiredError) {
                    return Response.json({ error: 'unauthorized' }, { status: 401 })
                }
                throw error
            }
            try {
                const response = await handler({ form, request })
                if (response.status >= 500) forgetMailgunToken(token)
                return response
            } catch (error) {
                forgetMailgunToken(token)
                throw error
            }
        })
    }
}
