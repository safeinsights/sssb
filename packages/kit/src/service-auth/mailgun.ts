import { isSimulated } from '../adapters/index'
import { devWebhookSecret } from '../adapters/fake/service-auth'
import { verifyMailgunSignature, WEBHOOK_REPLAY_TOLERANCE_MS } from '../core/webhook-signing'
import type { SenderVerdict } from '../core/inbound-email'
import { AuthRequiredError } from '../ports/errors'

/**
 * Mailgun inbound-webhook verification — the RECEIVING half of the Mailgun vendor, beside the
 * shared-secret job verifier (webhook.ts). It is the counterpart of that file: the pure signature math
 * lives in packages/kit/src/core/webhook-hmac.ts (verifyMailgunSignature, cross-checked against node:crypto),
 * while the two STATEFUL pieces live here — the signing-key lookup and the token replay guard.
 *
 * SIGNING KEY. Simulated mode reuses the per-checkout dev webhook secret (devWebhookSecret — the same
 * lazily-generated secret the job webhook uses; a shared "the dev secret" is fine for a hermetic world,
 * and it lets an integration test SIGN a request Mailgun-style and have it verify). Real mode uses
 * MAILGUN_WEBHOOK_SIGNING_KEY from the environment (the `email-inbound` cutover row). Null when real
 * mode has no key configured → verification always fails.
 *
 * NOTE ON FAKE MODE. The Simulator "compose inbound" flow does NOT go through this verifier — it calls
 * the shared intake function directly through a simulated-mode route (the honest mechanism; spoofing a
 * signature from the panel would be theater). This verifier still runs in simulated mode for the real
 * webhook route so its unit/integration test can exercise the true signed path.
 *
 * REPLAY GUARD. Mailgun sends a unique `token` per request; a replay of the same token inside the
 * freshness window is rejected. The store is an in-process Map of token→expiry, pruned lazily. Its
 * limit, recorded on purpose: it is per-process, so a multi-instance real deployment (several Lambdas)
 * would need a SHARED store (a small DynamoDB/Redis/Postgres table keyed by token) to make the guard
 * global — a cutover note. The timestamp freshness window is the primary, stateless guard; this token
 * set is the in-window dedupe on top. Like the shared-secret verifier, this ships in REAL builds; never add
 * `runtime = 'edge'` upstream.
 */

export interface MailgunSignatureFields {
    timestamp: string
    token: string
    signature: string
}

function signingKey(): string | null {
    return isSimulated ? devWebhookSecret() : (process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] ?? null)
}

/**
 * token -> expiry epoch ms; a token is a replay if seen while still within the window. The expiry is
 * the moment its SIGNATURE stops being fresh, not "tolerance from now": the timestamp may run up to the
 * tolerance AHEAD of our clock (verifyMailgunSignature checks both directions), so a token remembered
 * for only `now + tolerance` would be forgotten while a replay of it still verified.
 */
const seenTokens = new Map<string, number>()

function rememberToken(token: string, nowMs: number, timestampMs: number): boolean {
    // Prune expired entries first so the map can't grow unbounded across a long-lived process.
    for (const [seen, expiry] of seenTokens) {
        if (expiry <= nowMs) seenTokens.delete(seen)
    }
    if (seenTokens.has(token)) return false
    seenTokens.set(token, Math.max(nowMs, timestampMs) + WEBHOOK_REPLAY_TOLERANCE_MS)
    return true
}

/**
 * Verify a Mailgun inbound request's signature + freshness + single-use token, or throw the opaque
 * AuthRequiredError (→ 401 at the route). `now` is injectable for deterministic tests.
 */
export function verifyMailgunWebhook(fields: MailgunSignatureFields, now: Date = new Date()): void {
    const key = signingKey()
    if (!key) throw new AuthRequiredError()
    const result = verifyMailgunSignature({ ...fields, signingKey: key, toleranceMs: WEBHOOK_REPLAY_TOLERANCE_MS, now })
    if (!result.ok) throw new AuthRequiredError()
    if (!rememberToken(fields.token, now.getTime(), Number(fields.timestamp) * 1000)) throw new AuthRequiredError()
}

/**
 * Forget a token whose request was verified but NOT processed: the route's handler threw or answered 5xx.
 * The sender's retry of that message carries the same token, and refusing it as a replay would lose the
 * message. A replay of an unprocessed message is a retry, not a second delivery, so forgetting it opens
 * nothing the timestamp window does not already bound.
 */
export function forgetMailgunToken(token: string): void {
    seenTokens.delete(token)
}

/** Test-only: clear the replay set between cases so a reused fixture token doesn't leak across tests. */
export function __resetMailgunReplayGuard(): void {
    seenTokens.clear()
}

/**
 * The authserv-ids of Mailgun's inbound MX hosts, US and EU, as the `Authentication-Results` header Mailgun writes
 * names itself (`Authentication-Results: mxa.mailgun.org; dkim=pass header.d=example.com …`).
 */
export const MAILGUN_AUTHSERV_IDS: readonly string[] = [
    'mxa.mailgun.org',
    'mxb.mailgun.org',
    'mxa.eu.mailgun.org',
    'mxb.eu.mailgun.org',
]

/**
 * The sender verdict (`SenderVerdict`, @sssb/kit/core/inbound-email) of a message Mailgun's inbound route forwarded, read
 * from the form it posted: the domains (`header.d`) of the DKIM results that say `pass` in Mailgun's own
 * `Authentication-Results` header. Hand it to intake as `senderVerdict`, beside the `from` field (never `sender`).
 *
 * Which header is Mailgun's. Mailgun posts the message's headers, in order, as `message-headers` (a JSON array of
 * `[name, value]` pairs; its documentation, "Receiving Messages via HTTP through a forward() action"). A receiving
 * server writes its `Authentication-Results` at the top, above every header the message arrived with, and a sender
 * can write one of its own lower down, naming any server it likes. So only the TOPMOST `Authentication-Results` is read,
 * and only when its authserv-id is one of `authservIds` (Mailgun's own, `MAILGUN_AUTHSERV_IDS`); anything else, a
 * missing or unparseable `message-headers` included, is no verdict. Mailgun's `X-Mailgun-Dkim-Check-Result` is not
 * read: it says pass or fail without the signing domain, so it cannot be aligned with the `From` address.
 *
 * What this rests on, which the `email-inbound` cutover row checks on a live route: that Mailgun writes such a header
 * on every message its inbound route receives, at the top. A route where it does not files every sender
 * unauthenticated (closed), unless a sender's own header is then the topmost one: the cutover row's forged message is
 * that case, and it must come out unauthenticated.
 */
export function mailgunSenderVerdict(
    form: FormData,
    authservIds: readonly string[] = MAILGUN_AUTHSERV_IDS,
): SenderVerdict | null {
    const raw = form.get('message-headers')
    if (typeof raw !== 'string') return null
    let headers: unknown
    try {
        headers = JSON.parse(raw)
    } catch {
        return null
    }
    if (!Array.isArray(headers)) return null
    const topmost = headers.find(
        (header): header is [string, string] =>
            Array.isArray(header) &&
            typeof header[0] === 'string' &&
            typeof header[1] === 'string' &&
            header[0].trim().toLowerCase() === 'authentication-results',
    )
    return topmost ? dkimPassDomains(topmost[1], authservIds) : null
}

/**
 * The `header.d` of each `dkim=pass` result in one `Authentication-Results` value (RFC 8601), or null when its
 * authserv-id is not one of `authservIds`. Comments (`(1024-bit key)`) are dropped first; a result with no `header.d`
 * names no domain and is skipped, as is `header.i`, which an `i=` tag may set to a subdomain of `d=`.
 */
function dkimPassDomains(value: string, authservIds: readonly string[]): SenderVerdict | null {
    let text = value.replace(/\r?\n[ \t]*/g, ' ')
    for (let previous = ''; previous !== text;) {
        previous = text
        text = text.replace(/\([^()]*\)/g, ' ')
    }
    const [head = '', ...results] = text.split(';')
    const authservId = head.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
    if (!authservIds.some((id) => id.toLowerCase() === authservId)) return null
    const dkimPass = results.flatMap((result) => {
        if (!/^\s*dkim\s*=\s*pass(?:\s|$)/i.test(result)) return []
        const domain = /(?:^|\s)header\.d\s*=\s*"?([^\s";]+)"?/i.exec(result)?.[1]
        return domain ? [domain.toLowerCase()] : []
    })
    return { dkimPass }
}
