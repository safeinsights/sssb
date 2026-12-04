import {
    AuthRequiredError,
    DatabaseUnavailableError,
    ForbiddenError,
    LlmUnavailableError,
    NotFoundError,
    PreconditionFailedError,
    SecondFactorRequiredError,
    SecondFactorStepUpError,
} from '@sssb/kit/ports/errors'
import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'

/**
 * Maps port errors to HTTP for this app's route handlers, after the cross-site guard.
 *
 * Runs the cross-site guard (`refuseCrossSite`) before anything else. A person's session is a cookie the browser sends
 * by itself, and a page on a sibling subdomain can make it send a POST with that cookie and a `text/plain` body, which
 * needs no preflight, so the request would run as the person. A cross-site or non-JSON mutation is refused (403 or
 * 415) before `fn` runs. Every cookie-authenticated route gets that by calling withPortErrors with its request.
 */
export async function withPortErrors(request: Request, fn: () => Promise<Response>): Promise<Response> {
    const refused = refuseCrossSite(request)
    if (refused) return refused
    return mapPortErrors(fn)
}

async function mapPortErrors(fn: () => Promise<Response>): Promise<Response> {
    try {
        return await fn()
    } catch (error) {
        // Before AuthRequiredError, which it extends: signed in, but the session lacks the second factor the deployment
        // requires, so a client sends the person to the security page rather than to sign in.
        if (error instanceof SecondFactorRequiredError) {
            return Response.json({ error: 'second-factor-required' }, { status: 401 })
        }
        if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
        // Before ForbiddenError, which it extends: a client asks for a code and tries again, or sends a person with no
        // factor set up to the security page (`enrol`).
        if (error instanceof SecondFactorStepUpError) {
            return Response.json(
                { error: 'second-factor-step-up', maxAgeMinutes: error.maxAgeMinutes, enrol: error.enrol },
                { status: 403 },
            )
        }
        if (error instanceof ForbiddenError) return Response.json({ error: 'forbidden' }, { status: 403 })
        if (error instanceof NotFoundError) return Response.json({ error: 'not found' }, { status: 404 })
        // A request function that found the thing in another state than it needs (a race lost, a second click): 409.
        if (error instanceof PreconditionFailedError) return Response.json({ error: 'conflict' }, { status: 409 })
        if (error instanceof InvalidPayloadError) return Response.json({ error: 'invalid-payload' }, { status: 400 })
        if (error instanceof DatabaseUnavailableError) {
            // It may serve soon (a paused database waking, say): logged, and the client may ask again. Repeat a GET by
            // itself; a write may have happened, so let the person decide.
            console.warn(`database unavailable (${error.reason}): ${error.message}`)
            return Response.json(
                { error: 'database-unavailable', reason: error.reason },
                { status: 503, headers: { 'retry-after': String(error.retryAfterSeconds) } },
            )
        }
        if (error instanceof LlmUnavailableError) {
            // The model provider's rate limit, its overload, or a call that outran its deadline: logged, and the client
            // may ask again after the provider's own Retry-After, or ours. A tool loop may have run some tools already.
            console.warn(`llm unavailable (${error.reason}): ${error.message}`)
            return Response.json(
                { error: 'llm-unavailable', reason: error.reason },
                { status: 503, headers: { 'retry-after': String(error.retryAfterSeconds) } },
            )
        }
        throw error
    }
}

/** A request body that is not what the route reads: answered 400 `{ error: 'invalid-payload' }` by withPortErrors. */
class InvalidPayloadError extends Error {
    constructor() {
        super('invalid-payload')
        this.name = 'InvalidPayloadError'
    }
}

/**
 * The request's JSON body as a plain object, or InvalidPayloadError (a 400): a body that does not parse,
 * or parses to `null`, an array or a scalar, is the client's mistake, never a 500. Its fields are still
 * `unknown`: check each one's type before using it.
 */
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
    let body: unknown
    try {
        body = await request.json()
    } catch {
        throw new InvalidPayloadError()
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new InvalidPayloadError()
    return body as Record<string, unknown>
}

/** Postgres's own id shape (`gen_random_uuid()`), which every table's id has. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A path segment that must name a row: returned as is when it can be one, otherwise NotFoundError (a 404). An id that
 * cannot be one is bound to a `uuid` column as a cast error inside the query (a 500, and a probe signal).
 */
export function requireUuidParam(id: string): string {
    if (!UUID_PATTERN.test(id)) throw new NotFoundError()
    return id
}
