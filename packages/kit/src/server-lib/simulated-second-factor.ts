import { auth } from '../adapters/index'
import {
    confirmAuthenticator,
    proofCanStart,
    type ProofRefusal,
    regenerateBackupCodes,
    removeAuthenticator,
    secondFactorStateFor,
    startAuthenticator,
    type StoreOutcome,
} from '../adapters/fake/second-factor-store'
import type { SecondFactorProof } from '../ports/second-factor'

/**
 * The simulated identity provider's second-factor routes, served by the Simulator's catch-all
 * (`./simulator-api.ts`'s `ROUTES`, under `second-factor/*`): what `@sssb/kit/adapters/fake/second-factor-client`
 * calls in simulated mode, as the real client calls the identity provider's own API. INTERNAL: no `exports` entry.
 *
 * - GET `second-factor/state`: `{ factors, backupCodes }`.
 * - POST `second-factor/start`: a new pending authenticator secret, `{ status: 'done', value: { secret, uri } }`.
 * - POST `second-factor/confirm` `{ code }`: sets it up, answering the backup codes once.
 * - POST `second-factor/remove` and `second-factor/backup-codes`: without a proof, `{ status: 'confirm', needs: ['code'] }`
 *   (or a refusal when the change cannot start); with `{ proof: { code, kind? } }`, the change, once the code is taken.
 *
 * EACH ROUTE ACTS ON THE SIGNED-IN PERSON AND NOBODY ELSE: the person is `auth.requireUser()`'s (401 signed out), and
 * nothing in the body or the query names an account; only `code`, `proof.code` and `proof.kind` are read. That is the
 * structural self-only guarantee the profile route has, rather than `authorize(...)`, whose `User` rule grants a person
 * with the role `none` nothing under a fixed org source. The catch-all puts every route here behind the simulated-mode
 * 404 and the cross-site guard. An outcome is the port's (`SecondFactorOutcome`) without its functions: the client
 * puts them back. A refusal answers with a 4xx status as well, so a log shows it.
 */

type Outcome =
    | { status: 'done'; value: unknown }
    | { status: 'confirm'; needs: readonly 'code'[] }
    | { status: 'refused'; reason: ProofRefusal }

/** The longest code read: far past a backup code's ten characters and their separators, short of any abuse. */
const MAX_CODE_LENGTH = 64

const REFUSAL_STATUS: Readonly<Record<ProofRefusal, number>> = {
    'invalid-code': 422,
    'too-many-attempts': 429,
    failed: 409,
}

function answer(outcome: Outcome): Response {
    return Response.json(outcome, { status: outcome.status === 'refused' ? REFUSAL_STATUS[outcome.reason] : 200 })
}

function fromStore<T>(outcome: StoreOutcome<T>): Response {
    return answer(outcome.status === 'done' ? { status: 'done', value: outcome.value } : outcome)
}

/** The body as a plain object, or null when it is not one (absent, not JSON, an array, a scalar). */
async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
    const body: unknown = await request.json().catch(() => null)
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

function invalidPayload(): Response {
    return Response.json({ error: 'invalid-payload' }, { status: 400 })
}

function isCode(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_CODE_LENGTH
}

/** A code that is a string but cannot be one (empty, or past `MAX_CODE_LENGTH`): a wrong code, not a malformed body. */
function isWrongCode(value: unknown): boolean {
    return typeof value === 'string' && !isCode(value)
}

/** A wrong code refused without a look at the store: it counts towards no lockout, as it could match nothing. */
const WRONG_CODE: Outcome = { status: 'refused', reason: 'invalid-code' }

/**
 * The body's `proof`: absent (`undefined`), well formed, `'wrong-code'` when its code is a string that cannot be one,
 * or `null` when it is there but is not a proof at all.
 */
function readProof(body: Record<string, unknown> | null): SecondFactorProof | undefined | 'wrong-code' | null {
    if (!body || !Object.hasOwn(body, 'proof') || body['proof'] === undefined) return undefined
    const proof = body['proof']
    if (typeof proof !== 'object' || proof === null || Array.isArray(proof)) return null
    const code: unknown = (proof as Record<string, unknown>)['code']
    const kind: unknown = (proof as Record<string, unknown>)['kind']
    if (kind !== undefined && kind !== 'authenticator' && kind !== 'backup') return null
    if (isWrongCode(code)) return 'wrong-code'
    if (!isCode(code)) return null
    return kind === undefined ? { code } : { code, kind }
}

/** GET `second-factor/state`. */
async function state(): Promise<Response> {
    const user = await auth.requireUser()
    return Response.json(secondFactorStateFor(user.id))
}

/** POST `second-factor/start`: the account in the URI is the person's own address. */
async function start(): Promise<Response> {
    const user = await auth.requireUser()
    return fromStore(await startAuthenticator(user.id, user.email))
}

/** POST `second-factor/confirm` `{ code }`. */
async function confirm(request: Request): Promise<Response> {
    const user = await auth.requireUser()
    const code = (await jsonObject(request))?.['code']
    if (isWrongCode(code)) return answer(WRONG_CODE)
    if (!isCode(code)) return invalidPayload()
    return fromStore(await confirmAuthenticator(user.id, code))
}

/**
 * A sensitive change, `act`, behind a proof: with none, the first answer (confirm, or why it cannot start); with one,
 * the change once the code is taken.
 */
async function sensitive<T>(
    request: Request,
    act: (personId: string, proof: SecondFactorProof) => Promise<StoreOutcome<T>>,
): Promise<Response> {
    const user = await auth.requireUser()
    const proof = readProof(await jsonObject(request))
    if (proof === null) return invalidPayload()
    if (proof === 'wrong-code') return answer(WRONG_CODE)
    if (proof === undefined) {
        const cannot = proofCanStart(user.id)
        return answer(cannot ? { status: 'refused', reason: cannot } : { status: 'confirm', needs: ['code'] })
    }
    return fromStore(await act(user.id, proof))
}

/** POST `second-factor/remove` `{ proof? }`. */
function remove(request: Request): Promise<Response> {
    return sensitive(request, removeAuthenticator)
}

/** POST `second-factor/backup-codes` `{ proof? }`. */
function backupCodes(request: Request): Promise<Response> {
    return sensitive(request, regenerateBackupCodes)
}

type Handler = (request: Request) => Promise<Response>

/** The routes, keyed as the catch-all keys its own (the path after `/api/simulator/`). */
export const SECOND_FACTOR_ROUTES: Readonly<Record<string, Readonly<{ GET?: Handler; POST?: Handler }>>> = {
    'second-factor/state': { GET: state },
    'second-factor/start': { POST: start },
    'second-factor/confirm': { POST: confirm },
    'second-factor/remove': { POST: remove },
    'second-factor/backup-codes': { POST: backupCodes },
}
