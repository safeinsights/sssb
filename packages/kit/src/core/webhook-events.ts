import * as webhooksSeam from '@sssb/app-config/webhooks'
import {
    appWebhookEventKinds,
    type AppWebhookEventKind,
    type AppWebhookEventPayloadMap,
} from '@sssb/app-config/webhooks'

/**
 * The outbound-webhook event registry — PURE TypeScript (ADR-0006/-0012, lint-enforced): no
 * framework, no node builtins, so it is shared verbatim by the server (packages/kit/src/db/webhooks.ts) and the
 * static-demo twin. It names the events an instance can subscribe an endpoint to, types each event's
 * payload, and owns the retry backoff policy.
 *
 * FRAMEWORK/APP LINE (ADR-0012): the framework owns the backoff policy, the signed envelope, and its
 * OWN event kind (job.status_changed, emitted from recordJobStatus); app kinds (emitted from the app's
 * own mutation routes) register through the seam (appWebhookEventKinds), composed below. An adopter
 * adds events by editing src/app-config/webhooks.ts.
 */
export const FRAMEWORK_WEBHOOK_EVENT_KINDS = ['job.status_changed'] as const
type FrameworkWebhookEventKind = (typeof FRAMEWORK_WEBHOOK_EVENT_KINDS)[number]

/** The full event-kind union: framework base + the app's registered kinds. */
export type WebhookEventKind = FrameworkWebhookEventKind | AppWebhookEventKind

/** The composed registry (framework kinds + app kinds), name-order preserved. */
export const WEBHOOK_EVENT_KINDS: readonly WebhookEventKind[] = [
    ...FRAMEWORK_WEBHOOK_EVENT_KINDS,
    ...appWebhookEventKinds,
]

/**
 * Whether this app offers its teams outbound webhook endpoints (safeinsights/sssb#515): the seam's optional
 * `webhookEndpoints` export (`@sssb/app-config/webhooks`), else `true`, as before the setting existed. `false` hides
 * the webhook cards where SSSB renders them (the static demo's team page); on the server the app's own team page
 * decides whether it mounts them. Read through the namespace, so an app without the export still builds; a value
 * that is not a boolean counts as absent.
 */
export const WEBHOOK_ENDPOINTS_OFFERED: boolean =
    (webhooksSeam as Record<string, unknown>)['webhookEndpoints'] !== false

/** True iff `value` is one of the registered event kinds (validates an endpoint's subscribe list). */
export function isWebhookEventKind(value: unknown): value is WebhookEventKind {
    return typeof value === 'string' && (WEBHOOK_EVENT_KINDS as readonly string[]).includes(value)
}

/** What a change of an endpoint's event kinds did, as its audit row records it: the kinds it now takes, and those it no longer does. */
export interface WebhookKindsChange {
    added: string[]
    removed: string[]
}

/** What replacing `from` with `to` changes, or null when both name the same kinds, in whatever order. */
export function webhookKindsChange(from: readonly string[], to: readonly string[]): WebhookKindsChange | null {
    const added = to.filter((kind) => !from.includes(kind))
    const removed = from.filter((kind) => !to.includes(kind))
    return added.length + removed.length > 0 ? { added, removed } : null
}

/** `change`, made against one reading of an endpoint's kinds, applied to what it takes now. */
export function applyWebhookKindsChange(now: readonly string[], change: WebhookKindsChange | null): string[] {
    if (!change) return [...now]
    return [...new Set([...now.filter((kind) => !change.removed.includes(kind)), ...change.added])]
}

/** The payload shape carried by each framework event kind (also the `data` of the signed envelope). */
interface FrameworkWebhookEventPayloadMap {
    'job.status_changed': { jobId: string; jobKind: string; status: string; orgId: string }
}

/** The composed payload map (framework + app), so WebhookEventPayload covers every registered kind. */
type WebhookEventPayloadMap = FrameworkWebhookEventPayloadMap & AppWebhookEventPayloadMap

export type WebhookEventPayload = WebhookEventPayloadMap[WebhookEventKind]

/** The JSON envelope that is signed and POSTed to an endpoint. `id` is the delivery id — consumers
 *  MUST dedupe on it, because delivery is at-least-once (a claim-then-dispatch crash re-sends). */
export interface WebhookEnvelope {
    id: string
    kind: WebhookEventKind
    createdAt: string
    data: WebhookEventPayload
}

/**
 * Retry backoff policy. A delivery is attempted at enqueue time, then re-attempted after each of these
 * delays if it keeps failing; after MAX_DELIVERY_ATTEMPTS failed attempts it is marked 'dead' and never
 * retried again. The schedule is deliberately coarse and capped (1m → 5m → 30m → 2h → 6h) — enough
 * spread to ride out a counterparty's short outage without hammering it, short enough that a demo can
 * cross a step by advancing the world clock one hour. `attempt` is 1-based: the delay returned by
 * backoffDelayMs(n) is the wait BEFORE attempt n+1 (i.e. armed right after attempt n fails).
 */
export const BACKOFF_SCHEDULE_MS = [
    60_000, // after attempt 1 → wait 1m
    5 * 60_000, // after attempt 2 → wait 5m
    30 * 60_000, // after attempt 3 → wait 30m
    2 * 60 * 60_000, // after attempt 4 → wait 2h
    6 * 60 * 60_000, // after attempt 5 → wait 6h (only relevant if MAX rises above 5)
] as const

/** Max delivery attempts before a delivery is declared 'dead'. Five gives ~2h40m of retry spread. */
export const MAX_DELIVERY_ATTEMPTS = 5

/**
 * The backoff delay (ms) to wait before the next attempt, given how many attempts have now failed.
 * Clamped to the last schedule entry so a config change to MAX_DELIVERY_ATTEMPTS can't index past it.
 * `attempt` < 1 is treated as 1 (defensive).
 */
export function backoffDelayMs(attempt: number): number {
    const index = Math.min(Math.max(Math.floor(attempt), 1), BACKOFF_SCHEDULE_MS.length) - 1
    return BACKOFF_SCHEDULE_MS[index]!
}

/** True once `attemptCount` failed attempts have exhausted the retry budget (→ mark the delivery dead). */
export function isDeliveryDead(attemptCount: number): boolean {
    return attemptCount >= MAX_DELIVERY_ATTEMPTS
}
