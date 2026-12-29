import { WEBHOOKS_AUDIT_ACTOR } from '../core/audit'
import {
    type WebhookEnvelope,
    type WebhookEventKind,
    type WebhookEventPayload,
    type WebhookKindsChange,
    backoffDelayMs,
    isDeliveryDead,
    webhookKindsChange,
} from '../core/webhook-events'
import {
    WEBHOOK_DELIVERY_HEADER,
    WEBHOOK_EVENT_HEADER,
    WEBHOOK_SIGNATURE_HEADER,
    webhookSignatureHeader,
} from '../core/webhook-signing'
import type { ExpressionBuilder, Transaction } from 'kysely'
import type { Alongside, DbPort } from '../ports/db'
import { DatabaseUnavailableError } from '../ports/errors'
// TYPE-ONLY import (erased): keeps packages/kit/src/db free of a runtime @/adapters dependency — see WebhookDispatch.
import type { WebhookDispatch } from '../server-lib/webhook-dispatch'
import { recordAuditEventIn } from './audit'
import {
    beforeDeadline,
    type DrainBudget,
    type DrainLeft,
    drainFairly,
    listingLimit,
    resolveDrainBudget,
} from './drain-budget'
import { family } from './family'
import { insertLots, REQUEST_BYTES } from './insert-lots'
import { keysetPage, type KeysetPage } from './keyset'
import type { KeysetPosition } from '../core/keyset'
import type { DB } from './schema'
import { allTenantIds } from './tenant-lookup'
import { booleanValue, instantValue, textValue, uuidValue } from './typed-value'

/** timestamptz comes back from both engines as a Date; local (avoids a jobs.ts import cycle since
 *  jobs.ts imports enqueueWebhookEvent from here). */
function iso(value: unknown): string {
    return value instanceof Date ? value.toISOString() : String(value)
}

// ---------------------------------------------------------------------------
// Emission — cheap: enqueue a delivery row per matching enabled endpoint. NO dispatch here; the drain
// (runDueDeliveries) does the network effect on the next tick. An app's route queues its event in the transaction
// that makes the change (enqueueWebhookEventIn, safeinsights/sssb#1116), as it records its audit row there.
// ---------------------------------------------------------------------------

/** What an event is, for the transaction that makes the change: its tenant is the transaction's. */
export interface WebhookEventInTransaction {
    orgId: string
    kind: WebhookEventKind
    payload: WebhookEventPayload
}

/**
 * Fan an event out to durable delivery rows on the caller's transaction (safeinsights/sssb#1116): one per enabled
 * endpoint in `orgId` subscribed to `kind`, in the tenant `trx` is scoped to (`db.withTenant`'s), never one the caller
 * names. Call it inside the `withTenant` that makes the change, beside its `recordAuditEventIn`, so the change, its
 * audit row and its deliveries commit together or not at all: a failed enqueue rolls the change back, and a client's
 * retry cannot make the record twice. Outside a tenant's transaction it throws before it reads anything, whether or
 * not an endpoint would match, since a deployment's row-level security would show it none and lose the event.
 *
 * Endpoints are few per org, so the subscription filter is a JS `.includes` over the parsed `event_kinds` array rather
 * than a jsonb-operator predicate (portable across pglite/pg without the `?`/`@>` operator-vs-placeholder ambiguity).
 * `next_attempt_at` is `now` (the world clock's instant where there is one, else the server's), so the next drain
 * attempts delivery at once. Returns how many deliveries were enqueued (0 = no matching endpoint). Delivery is
 * at-least-once once the transaction commits; the envelope carries the delivery id for consumers to dedupe on.
 */
export async function enqueueWebhookEventIn(
    db: DbPort,
    trx: Transaction<DB>,
    input: WebhookEventInTransaction,
    now: Date = db.now?.() ?? new Date(),
): Promise<number> {
    return enqueueWebhookEventsIn(db, trx, [input], now)
}

/**
 * {@link enqueueWebhookEventIn} for many events at once (safeinsights/sssb#1338): what a job that changes a batch of
 * records calls beside its `recordAuditEventsIn`. However many events it is handed, it reads the transaction's tenant
 * once and the teams' endpoints once (once more for each further `TEAMS_PER_READ` teams), and inserts every delivery
 * together: one statement for up to `DELIVERIES_PER_INSERT` deliveries (events times the endpoints that take them), and
 * one more for each further lot, all on `trx`, so they commit with the change or not at all. The events may be several
 * teams', each reaching its own team's endpoints alone. Returns how many deliveries were enqueued in all; an empty list
 * is 0, and asks nothing.
 *
 * Nothing is sent here. The scheduled tick's drain starts a bounded number of deliveries a tick, the tenants in turn and
 * each tenant's endpoints in turn (`runDueDeliveries`), so a large batch is delivered over many ticks, beside whatever
 * else is due.
 */
export async function enqueueWebhookEventsIn(
    db: DbPort,
    trx: Transaction<DB>,
    inputs: readonly WebhookEventInTransaction[],
    now: Date = db.now?.() ?? new Date(),
): Promise<number> {
    if (inputs.length === 0) return 0
    if (inputs.some((input) => 'tenantId' in input)) {
        throw new Error(
            'SSSB: enqueueWebhookEventIn, like enqueueWebhookEventsIn, takes no tenantId: an event is queued in the tenant its transaction is scoped to',
        )
    }
    // Outside a tenant's transaction a deployment's row-level security shows no endpoint and the event would be lost
    // without a word, where the simulated database (which bypasses it) would fail the insert instead: refuse it alike.
    if ((await family.tenantInScope(trx)) === null) {
        throw new Error(
            'SSSB: enqueueWebhookEventIn, like enqueueWebhookEventsIn, runs inside db.withTenant(), on the transaction it hands you',
        )
    }
    const endpointsOf = new Map<string, { id: string; kinds: string[] }[]>()
    // Each team once, however its events spell it: named in two reads, it would be sent everything twice.
    const teams = [...new Map(inputs.map(({ orgId }) => [uuidKey(orgId), orgId])).values()]
    for (let from = 0; from < teams.length; from += TEAMS_PER_READ) {
        const read = trx
            .selectFrom('webhook_endpoints')
            .select(['id', 'org_id', 'event_kinds'])
            .where((eb) =>
                eb(
                    'org_id',
                    'in',
                    teams.slice(from, from + TEAMS_PER_READ).map((team) => uuidValue(eb, team)),
                ),
            )
            .where((eb) => eb('enabled', '=', booleanValue(eb, true)))
        for (const { id, org_id, event_kinds } of await read.execute()) {
            const team = uuidKey(org_id)
            endpointsOf.set(team, [...(endpointsOf.get(team) ?? []), { id, kinds: event_kinds as string[] }])
        }
    }
    const deliveries = inputs.flatMap(({ orgId, kind, payload }) =>
        (endpointsOf.get(uuidKey(orgId)) ?? [])
            .filter((endpoint) => endpoint.kinds.includes(kind))
            .map((endpoint) => ({ endpointId: endpoint.id, kind, payload })),
    )
    const most = { rows: DELIVERIES_PER_INSERT, bytes: REQUEST_BYTES }
    for (const lot of insertLots(deliveries, most, payloadBytes)) {
        await trx
            .insertInto('webhook_deliveries')
            .values((eb) => {
                const cast = lot.length <= DELIVERIES_CAST
                return lot.map(({ endpointId, kind, payload }) => ({
                    tenant_id: family.scopedTenant(),
                    endpoint_id: cast ? uuidValue(eb, endpointId) : endpointId,
                    event_kind: cast ? textValue(eb, kind) : kind,
                    payload: family.json(payload),
                    next_attempt_at: cast ? instantValue(eb, now) : now,
                }))
            })
            .execute()
    }
    return deliveries.length
}

/** A uuid however it was spelled: Postgres reads capitals, braces and missing hyphens as the same one. */
const uuidKey = (id: string): string => id.toLowerCase().replace(/[{}-]/g, '')

/** The most teams one read of the endpoints names: about 40 characters of SQL each, under the limit below. */
const TEAMS_PER_READ = 1_000

/**
 * The most deliveries one insert holds. The RDS Data API takes at most 65,536 characters of SQL a statement (AWS's
 * `ExecuteStatement` reference), and its driver sends about 190 for each row, so 250 leave a quarter of it spare. It is
 * the tighter bound: Postgres's 65,535 parameters would hold 16,000 rows of four.
 */
const DELIVERIES_PER_INSERT = 250

/**
 * The most deliveries whose values are cast (./typed-value.ts), which spares a new server the call that asks for their
 * types: a cast row is about 240 characters, so 200 leave the same room as a full lot does uncast. A larger lot goes
 * uncast, and is asked about once.
 */
const DELIVERIES_CAST = 200

/** A payload's bytes in the request: a `jsonb` parameter is JSON text inside the request's own JSON, escaped once more. */
const payloadBytes = ({ payload }: { payload: WebhookEventPayload }): number =>
    new TextEncoder().encode(JSON.stringify(JSON.stringify(payload))).byteLength

/**
 * {@link enqueueWebhookEventIn} in a transaction of its own, for a caller with no change to share it with. A route
 * that changes a record queues its event in that change's transaction instead: queued after the commit, an event a
 * failed enqueue loses leaves the record without it. The framework's own `job.status_changed` is queued this way,
 * after the status commits, on purpose: a job's status must stand whether or not its event could be queued
 * (`recordJobStatus`, ./jobs.ts).
 */
export async function enqueueWebhookEvent(
    db: DbPort,
    input: { tenantId: string; orgId: string; kind: WebhookEventKind; payload: WebhookEventPayload },
    now: Date = db.now?.() ?? new Date(),
): Promise<number> {
    const { tenantId, ...event } = input
    return db.withTenant(tenantId, (trx) => enqueueWebhookEventIn(db, trx, event, now))
}

// ---------------------------------------------------------------------------
// The delivery drain — the outbound twin of runDueSchedules. Same per-tenant
// (tenants × withTenant) shape and per-item fault isolation, because job_schedules/webhook_deliveries
// are both FORCE-RLS and a raw cross-tenant scan only *appears* to work on pglite (build-notes).
// ---------------------------------------------------------------------------

/** What one delivery drain did, and what it left for a later tick (`deferred`, `stoppedBy`: ./drain-budget.ts). */
export interface DrainResult extends DrainLeft {
    delivered: number
    failed: number
    dead: number
}

/** How `runDueDeliveries` claims a delivery, beyond its budget. */
export interface DeliveryDrainOptions {
    /**
     * How much later than its backoff a claimed delivery is next due (safeinsights/sssb#951): the scheduled tick passes
     * its server's limit less 30 seconds, since `now` is read once at the tick's start and a delivery claimed late in a
     * longer tick would otherwise be due again, to a tick that overlaps it, while its POST is still under way. Absent,
     * none: the Simulator's controls, its other caller, run under no server limit.
     */
    leaseExtraMs?: number
}

/**
 * Drains every retryable delivery (`pending`/`failed`) whose next_attempt_at is due at `now`, per
 * tenant, in three phases per delivery so a non-idempotent network POST is never held inside a DB
 * transaction and concurrent ticks can't double-send:
 *
 *   1. CLAIM (txn) — lock the delivery FOR UPDATE, re-check it's still due, bump attempt_count and
 *      PESSIMISTICALLY arm next_attempt_at with the backoff (assume failure). Committing the claim
 *      advances next_attempt_at into the future, so a racing tick sees "not due" and skips.
 *   2. DISPATCH (no txn) — sign the envelope and POST it through the dispatch seam.
 *   3. RECORD (txn) — write the real outcome: delivered, or failed/dead, with its audit event when it has one.
 *
 * Delivery is therefore AT-LEAST-ONCE (a crash between claim and record re-sends at the backoff time,
 * until the attempts are spent); the envelope carries the delivery id so consumers dedupe. An audit event is written on first success
 * (webhook.delivered) and on death (webhook.dead) — the durable, append-only webhook record.
 *
 * BOUND. With a budget, one call attempts at most `budget.maxItems` deliveries and starts none after
 * `budget.deadline`, taking one due delivery from each tenant in turn, and within a tenant one from each of its
 * endpoints in turn, the tenants, the endpoints and each endpoint's listed deliveries in a fresh random order
 * (./drain-budget.ts). So one slow endpoint or long backlog cannot hold another tenant's deliveries past the tick, nor
 * another endpoint's of its own tenant (safeinsights/sssb#1349); `runScheduledTick` always passes one. Without a budget it drains every due delivery, each
 * tenant's oldest first. The result says how many due deliveries it left for a later tick and why. A
 * `DatabaseUnavailableError` is not counted as a failed delivery: it stops the drain and is thrown
 * (safeinsights/sssb#394).
 */
export async function runDueDeliveries(
    db: DbPort,
    now: Date,
    dispatch: WebhookDispatch,
    budget?: DrainBudget,
    options: DeliveryDrainOptions = {},
): Promise<DrainResult> {
    const limit = resolveDrainBudget(budget)
    const counts = { delivered: 0, failed: 0, dead: 0 }
    // BOUNDED AND FAIR (./drain-budget.ts, safeinsights/sssb#97): at most `limit.maxItems` attempts, none started
    // after its deadline, one tenant's delivery at a time in turn. A due delivery left over is not claimed, so the
    // next tick lists it again.
    if (!beforeDeadline(limit)) return { ...counts, deferred: 0, stoppedBy: 'time' }
    await db.ready()
    const tenants = await allTenantIds(db)
    const perTenant = listingLimit(limit)
    const left = await drainFairly(
        tenants,
        limit,
        (tenantId) =>
            db.withTenant(tenantId, (trx) => {
                if (perTenant === null) return everyDueDelivery(trx, now)
                return (
                    trx
                        .selectFrom((due) =>
                            due
                                .selectFrom('webhook_deliveries')
                                .select(['id', 'endpoint_id', 'next_attempt_at'])
                                // Its place among its own endpoint's due deliveries, oldest first.
                                .select((eb) =>
                                    eb.fn
                                        .agg<string>('row_number')
                                        .over((o) =>
                                            o.partitionBy('endpoint_id').orderBy('next_attempt_at').orderBy('id'),
                                        )
                                        .as('turn'),
                                )
                                .where('status', 'in', ['pending', 'failed'])
                                .where('next_attempt_at', '<=', now)
                                .as('due'),
                        )
                        .select(['id', 'endpoint_id'])
                        // Every endpoint's first before any endpoint's second (safeinsights/sssb#1349), so one endpoint's
                        // backlog cannot fill the listing.
                        .orderBy('turn')
                        .orderBy('next_attempt_at')
                        .orderBy('id')
                        .limit((eb) => deliveriesListed(eb, perTenant))
                        .execute()
                )
            }),
        (row) => row.id,
        async (row, tenantId) => {
            try {
                const outcome = await deliverOne(
                    db,
                    now,
                    { id: row.id, tenant_id: tenantId },
                    dispatch,
                    Math.max(0, options.leaseExtraMs ?? 0),
                )
                if (outcome === 'delivered') counts.delivered += 1
                else if (outcome === 'failed') counts.failed += 1
                else if (outcome === 'dead') counts.dead += 1
            } catch (error) {
                // A bad row must not stall the rest — its next_attempt_at may not have advanced, so it's
                // retried on the next tick (the runDueSchedules fault-isolation precedent). The database being
                // unavailable is not a bad row: it stops the drain, for the tick to answer 503 (safeinsights/sssb#394).
                if (error instanceof DatabaseUnavailableError) throw error
                counts.failed += 1
            }
        },
        (row) => row.endpoint_id,
    )
    return { ...counts, ...left }
}

/**
 * How many due deliveries a bounded drain lists for a tenant: `least`, or two for each of its endpoints where that is
 * more. So every endpoint is among those the drain shuffles, however many have a backlog, and one whose oldest delivery
 * cannot be claimed has another to offer. `DELIVERIES_LISTED_MOST` keeps the answer inside the RDS Data API's 1 MiB.
 */
const deliveriesListed = (eb: ExpressionBuilder<DB, never>, least: number) =>
    eb
        .selectFrom('webhook_endpoints')
        .select((e) =>
            e
                .fn<number>('greatest', [
                    e.val(least),
                    e.fn('least', [e(e.fn.countAll(), '*', e.lit(2)), e.lit(DELIVERIES_LISTED_MOST)]),
                ])
                .as('listed'),
        )
const DELIVERIES_LISTED_MOST = 4_000

/**
 * Every due delivery of the transaction's tenant, oldest first, for a drain with no bound: read `DELIVERIES_LISTED_MOST`
 * at a time, since the RDS Data API answers with at most 1 MiB (safeinsights/sssb#1355). Paged by id and sorted here: a
 * page that went on from a `next_attempt_at` would skip rows, a `Date` having lost its microseconds.
 */
async function everyDueDelivery(trx: Transaction<DB>, now: Date): Promise<{ id: string; endpoint_id: string }[]> {
    const due: { id: string; endpoint_id: string; at: number }[] = []
    for (let after: string | null = null; ; after = due.at(-1)!.id) {
        const page = await trx
            .selectFrom('webhook_deliveries')
            .select(['id', 'endpoint_id', 'next_attempt_at'])
            .where('status', 'in', ['pending', 'failed'])
            .where('next_attempt_at', '<=', now)
            .$if(after !== null, (qb) => qb.where('id', '>', after))
            .orderBy('id')
            .limit(DELIVERIES_LISTED_MOST)
            .execute()
        for (const { id, endpoint_id, next_attempt_at } of page) {
            due.push({ id, endpoint_id, at: new Date(next_attempt_at).getTime() })
        }
        // Sorted once all are read: until then the last one's id is where the next page goes on.
        if (page.length < DELIVERIES_LISTED_MOST) {
            return due.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
        }
    }
}

interface Claim {
    attempt: number
    endpointId: string
    orgId: string
    url: string
    secret: string
    kind: WebhookEventKind
    payload: WebhookEventPayload
    createdAt: string
}

async function deliverOne(
    db: DbPort,
    now: Date,
    delivery: { id: string; tenant_id: string },
    dispatch: WebhookDispatch,
    leaseExtraMs: number,
): Promise<'delivered' | 'failed' | 'dead' | 'skipped'> {
    // Phase 1: claim under the row lock.
    const claim = await db.withTenant(delivery.tenant_id, async (trx): Promise<Claim | 'skip' | 'dead'> => {
        const row = await trx
            .selectFrom('webhook_deliveries as d')
            .innerJoin('webhook_endpoints as e', 'e.id', 'd.endpoint_id')
            .select([
                'd.status as status',
                'd.event_kind as event_kind',
                'd.payload as payload',
                'd.attempt_count as attempt_count',
                'd.next_attempt_at as next_attempt_at',
                'd.created_at as created_at',
                'e.id as endpoint_id',
                'e.org_id as org_id',
                'e.url as url',
                'e.secret as secret',
                'e.enabled as enabled',
            ])
            .where('d.id', '=', delivery.id)
            .$call(family.lockRow)
            .executeTakeFirst()
        // Re-check under the lock: a concurrent tick may have delivered it, killed it, or advanced its
        // next_attempt_at past `now`.
        if (!row || !['pending', 'failed'].includes(row.status) || new Date(row.next_attempt_at) > now) return 'skip'

        // Never posted again: a death, with the audit record that says which. Either the endpoint was disabled after the
        // enqueue, or the attempts are spent and no outcome was ever recorded beside the last one (a crash, or an event
        // that could not be written), which must not become another post at every backoff.
        const spent = isDeliveryDead(row.attempt_count)
        const attempt = row.attempt_count + (spent ? 0 : 1)
        if (!row.enabled || spent) {
            await trx
                .updateTable('webhook_deliveries')
                .set({
                    status: 'dead',
                    attempt_count: attempt,
                    // For spent attempts, the last one's own error stays, when it left one.
                    ...(row.enabled ? {} : { last_error: 'endpoint disabled' }),
                })
                .where('id', '=', delivery.id)
                .execute()
            await recordAuditEventIn(db, trx, {
                orgId: row.org_id,
                actorUserId: WEBHOOKS_AUDIT_ACTOR,
                action: 'webhook.dead',
                subjectType: 'WebhookDelivery',
                subjectId: delivery.id,
                detail: {
                    eventKind: row.event_kind,
                    endpointId: row.endpoint_id,
                    ...(row.enabled
                        ? { attempts: attempt, reason: 'retries-exhausted' }
                        : { reason: 'endpoint-disabled' }),
                },
            })
            return 'dead'
        }
        // Pessimistic claim: bump the attempt and arm the next retry NOW (assume this attempt fails).
        // Phase 3 overwrites status on success. Even the would-be-final attempt arms a future
        // next_attempt_at so a crash before phase 3 doesn't hot-loop; phase 3 sets 'dead'.
        await trx
            .updateTable('webhook_deliveries')
            .set({
                status: 'failed',
                attempt_count: attempt,
                next_attempt_at: new Date(now.getTime() + backoffDelayMs(attempt) + leaseExtraMs),
            })
            .where('id', '=', delivery.id)
            .execute()
        return {
            attempt,
            endpointId: row.endpoint_id,
            orgId: row.org_id,
            url: row.url,
            secret: row.secret,
            kind: row.event_kind as WebhookEventKind,
            payload: row.payload as WebhookEventPayload,
            createdAt: iso(row.created_at),
        }
    })

    if (claim === 'skip') return 'skipped'
    if (claim === 'dead') return 'dead'

    // Phase 2: sign + dispatch OUTSIDE the transaction. Build the body string ONCE so the bytes signed
    // are byte-identical to the bytes sent (and recorded by the fake for the counterparty to verify).
    const timestampSec = Math.floor(now.getTime() / 1000)
    const envelope: WebhookEnvelope = {
        id: delivery.id,
        kind: claim.kind,
        createdAt: claim.createdAt,
        data: claim.payload,
    }
    const body = JSON.stringify(envelope)
    const headers = {
        'content-type': 'application/json',
        [WEBHOOK_SIGNATURE_HEADER]: webhookSignatureHeader(claim.secret, body, timestampSec),
        [WEBHOOK_EVENT_HEADER]: claim.kind,
        [WEBHOOK_DELIVERY_HEADER]: delivery.id,
    }
    const dispatchResult = await dispatch({
        deliveryId: delivery.id,
        endpointId: claim.endpointId,
        url: claim.url,
        headers,
        body,
    })

    // Phase 3: record the real outcome, and on first success and on death its audit row, in the one transaction: a
    // status says what happened only beside the row that records it. If the row cannot be written the claim's armed
    // retry stands, so a delivery the consumer did get may be sent again, up to its last attempt, which the delivery id
    // lets it drop (safeinsights/sssb#613). The detail says which event went to which endpoint, and after how many
    // attempts (safeinsights/sssb#455): deleting an endpoint deletes its deliveries, so the subject id alone stops
    // saying what happened. Never the URL, which may carry a credential in its query.
    const which = { eventKind: claim.kind, endpointId: claim.endpointId, attempts: claim.attempt }
    const record = { orgId: claim.orgId, actorUserId: WEBHOOKS_AUDIT_ACTOR, subjectId: delivery.id } as const
    return db.withTenant(delivery.tenant_id, async (trx): Promise<'delivered' | 'failed' | 'dead'> => {
        if (dispatchResult.delivered) {
            await trx
                .updateTable('webhook_deliveries')
                .set({ status: 'delivered', last_error: null, delivered_at: now })
                .where('id', '=', delivery.id)
                .execute()
            await recordAuditEventIn(db, trx, {
                ...record,
                action: 'webhook.delivered',
                subjectType: 'WebhookDelivery',
                detail: which,
            })
            return 'delivered'
        }
        const dead = isDeliveryDead(claim.attempt)
        await trx
            .updateTable('webhook_deliveries')
            .set({ status: dead ? 'dead' : 'failed', last_error: dispatchResult.error ?? 'delivery failed' })
            .where('id', '=', delivery.id)
            .execute()
        if (!dead) return 'failed'
        await recordAuditEventIn(db, trx, {
            ...record,
            action: 'webhook.dead',
            subjectType: 'WebhookDelivery',
            detail: { ...which, reason: 'retries-exhausted' },
        })
        return 'dead'
    })
}

// ---------------------------------------------------------------------------
// Org-facing endpoint management (the org-admin card, all authorize()-gated at the route).
// ---------------------------------------------------------------------------

export interface EndpointView {
    id: string
    url: string
    eventKinds: string[]
    enabled: boolean
    createdAt: string
}

/** The active org's endpoints, newest-first. Never returns the secret (shown once on create only). */
export async function listEndpointsForOrg(db: DbPort, tenantId: string, orgId: string): Promise<EndpointView[]> {
    return db.withTenant(
        tenantId,
        async (trx) => {
            const rows = await trx
                .selectFrom('webhook_endpoints')
                .select(['id', 'url', 'event_kinds', 'enabled', 'created_at'])
                .where('org_id', '=', orgId)
                .orderBy('created_at', 'desc')
                .execute()
            return rows.map((r) => ({
                id: r.id,
                url: r.url,
                eventKinds: r.event_kinds as string[],
                enabled: r.enabled,
                createdAt: iso(r.created_at),
            }))
        },
        { readOnly: true },
    )
}

/** One delivery of a team's endpoints, as its admins see it (`listDeliveriesForOrg`). Never its payload or secret. */
export interface DeliveryView {
    id: string
    endpointId: string
    /** The endpoint's URL, as the endpoints list shows it to the same admins. */
    endpointUrl: string
    eventKind: string
    status: 'pending' | 'delivered' | 'failed' | 'dead'
    attemptCount: number
    nextAttemptAt: string
    /** What the last attempt answered: a status, `timed out`, `connection failed`; never an address. */
    lastError: string | null
    createdAt: string
    deliveredAt: string | null
}

/** The most deliveries one page of `listDeliveriesForOrg` holds, whatever the route asks (the route's own clamp is 100). */
export const DELIVERY_PAGE_LIMIT = 50

/**
 * One page of the deliveries of `orgId`'s endpoints, newest first (safeinsights/sssb#1115), through the keyset pager
 * (`./keyset.ts`), so every page is the same tenant- and team-scoped query. A delivery carries no team of its own: it is
 * the team's when its endpoint is, which the query asks of every row (`endpoint_id IN (the team's endpoints)`), so a
 * delivery of another team's endpoint is never on the page, and neither is one of an endpoint since deleted (its
 * deliveries go with it). `after` is the parsed cursor (`parseDbKeysetCursor`), `limit` is clamped to
 * {@link DELIVERY_PAGE_LIMIT}. The route authorizes before it calls this.
 */
export async function listDeliveriesForOrg(
    db: DbPort,
    request: { tenantId: string; orgId: string; after: KeysetPosition | null; limit: number },
): Promise<KeysetPage<DeliveryView>> {
    const page = await keysetPage(
        db,
        {
            tenantId: request.tenantId,
            after: request.after,
            limit: Math.max(1, Math.min(Math.floor(request.limit) || DELIVERY_PAGE_LIMIT, DELIVERY_PAGE_LIMIT)),
        },
        // The pager names `created_at` and `id` unqualified, so the endpoint is reached by subqueries, never a join that
        // would bring a second `id` and `created_at` into the query.
        (trx: Transaction<DB>) =>
            trx
                .selectFrom('webhook_deliveries')
                .select((eb) => [
                    'id',
                    'endpoint_id',
                    'event_kind',
                    'status',
                    'attempt_count',
                    'next_attempt_at',
                    'last_error',
                    'created_at',
                    'delivered_at',
                    eb
                        .selectFrom('webhook_endpoints as e')
                        .select('e.url')
                        .whereRef('e.id', '=', 'webhook_deliveries.endpoint_id')
                        .as('endpoint_url'),
                ])
                .where('endpoint_id', 'in', (eb) =>
                    eb.selectFrom('webhook_endpoints as e').select('e.id').where('e.org_id', '=', request.orgId),
                ),
    )
    return {
        nextCursor: page.nextCursor,
        rows: page.rows.map((r) => ({
            id: r.id,
            endpointId: r.endpoint_id,
            endpointUrl: r.endpoint_url ?? '',
            eventKind: r.event_kind,
            status: r.status as DeliveryView['status'],
            attemptCount: r.attempt_count,
            nextAttemptAt: iso(r.next_attempt_at),
            lastError: r.last_error,
            createdAt: iso(r.created_at),
            deliveredAt: r.delivered_at ? iso(r.delivered_at) : null,
        })),
    }
}

/**
 * Creates an endpoint for the active org. The secret is generated by the caller (route) and shown once. `alongside` runs
 * in the same transaction, after the insert: the place for its audit row.
 */
export async function createEndpoint(
    db: DbPort,
    input: {
        tenantId: string
        orgId: string
        url: string
        eventKinds: WebhookEventKind[]
        secret: string
        createdBy: string
    },
    alongside?: Alongside<{ id: string }>,
): Promise<{ id: string }> {
    return db.withTenant(input.tenantId, async (trx) => {
        const endpoint = await trx
            .insertInto('webhook_endpoints')
            .values({
                tenant_id: input.tenantId,
                org_id: input.orgId,
                url: input.url,
                secret: input.secret,
                event_kinds: family.json(input.eventKinds),
                created_by: input.createdBy,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        await alongside?.(trx, endpoint)
        return endpoint
    })
}

/**
 * Resolves an endpoint id to its owning org ONLY when it belongs to `orgId` within `tenantId` — null
 * both when absent and when it belongs to another org (a foreign endpoint is indistinguishable from a
 * missing one, so another org's endpoint ids can't be probed; the same doctrine as jobForOrg). The route calls it
 * after authorize(), so a person who may not manage endpoints gets the same 403 whether or not the id exists
 * (safeinsights/sssb#137). An ordinary `withTenant`, not a read-only one: the change that follows names the endpoint by
 * its id alone, and rests on this answer.
 */
export async function endpointForOrg(
    db: DbPort,
    tenantId: string,
    orgId: string,
    endpointId: string,
): Promise<{ id: string } | null> {
    return db.withTenant(tenantId, async (trx) => {
        const row = await trx
            .selectFrom('webhook_endpoints')
            .select('id')
            .where('id', '=', endpointId)
            .where('org_id', '=', orgId)
            .executeTakeFirst()
        return row ? { id: row.id } : null
    })
}

/** What `updateEndpoint` did, for its `alongside`: `kinds` is null when the endpoint takes the kinds it took before. */
export interface EndpointUpdate {
    id: string
    kinds: WebhookKindsChange | null
}

/**
 * Turns an endpoint on or off, changes the event kinds it takes, or both at once (scoped to the active org by the
 * caller's prior endpointForOrg check). Its URL and its signing secret stay. `eventKinds` replaces the whole list, and
 * reaches events queued from then on: a delivery already queued is sent whatever the endpoint takes now.
 *
 * `alongside` runs in the same transaction, and only when a row changed: an endpoint deleted meanwhile, or handed the
 * kinds it already takes, leaves no audit row. It is told which kinds were added and removed, read from the row under its
 * lock, so two changes at once are each judged against what the other left, and what it throws (a step-up the added kinds
 * need) undoes the change. Answers whether the endpoint is there.
 */
export async function updateEndpoint(
    db: DbPort,
    tenantId: string,
    endpointId: string,
    change: { enabled?: boolean | undefined; eventKinds?: readonly WebhookEventKind[] | undefined },
    alongside?: Alongside<EndpointUpdate>,
): Promise<boolean> {
    const { enabled, eventKinds } = change
    return db.withTenant(tenantId, async (trx) => {
        let kinds: WebhookKindsChange | null = null
        if (eventKinds) {
            const row = await trx
                .selectFrom('webhook_endpoints')
                .select('event_kinds')
                .where('id', '=', endpointId)
                .$call(family.lockRow)
                .executeTakeFirst()
            if (!row) return false
            kinds = webhookKindsChange(row.event_kinds as string[], eventKinds)
        }
        if (enabled === undefined && !kinds) return true
        const changed = await trx
            .updateTable('webhook_endpoints')
            .set({
                ...(enabled !== undefined && { enabled }),
                ...(kinds && eventKinds && { event_kinds: family.json([...eventKinds]) }),
            })
            .where('id', '=', endpointId)
            .executeTakeFirst()
        if (Number(changed.numUpdatedRows) === 0) return false
        await alongside?.(trx, { id: endpointId, kinds })
        return true
    })
}

/** {@link updateEndpoint} for the switch alone. */
export async function setEndpointEnabled(
    db: DbPort,
    tenantId: string,
    endpointId: string,
    enabled: boolean,
    alongside?: Alongside<{ id: string }>,
): Promise<void> {
    await updateEndpoint(db, tenantId, endpointId, { enabled }, alongside)
}

/**
 * Delete an endpoint (its deliveries cascade — migration 0010). `alongside` runs in the same transaction, and only when
 * a row was deleted, so two deletes at once record one.
 */
export async function deleteEndpoint(
    db: DbPort,
    tenantId: string,
    endpointId: string,
    alongside?: Alongside<{ id: string }>,
): Promise<void> {
    await db.withTenant(tenantId, async (trx) => {
        const gone = await trx.deleteFrom('webhook_endpoints').where('id', '=', endpointId).executeTakeFirst()
        if (Number(gone.numDeletedRows) > 0) await alongside?.(trx, { id: endpointId })
    })
}

// ---------------------------------------------------------------------------
// Simulator world views — cross-tenant reads (simulated-mode-only; the route gates them), the
// listSchedulesForWorld precedent: reach past the tenant RLS scope on purpose via the raw handle.
// ---------------------------------------------------------------------------

export interface WorldEndpoint {
    id: string
    url: string
    eventKinds: string[]
    enabled: boolean
    tenantSlug: string
    orgSlug: string
}

export async function listEndpointsForWorld(db: DbPort): Promise<WorldEndpoint[]> {
    await db.ready()
    const rows = await db
        .getDb()
        .selectFrom('webhook_endpoints')
        .innerJoin('tenants', 'tenants.id', 'webhook_endpoints.tenant_id')
        .innerJoin('organizations', 'organizations.id', 'webhook_endpoints.org_id')
        .select([
            'webhook_endpoints.id as id',
            'webhook_endpoints.url as url',
            'webhook_endpoints.event_kinds as event_kinds',
            'webhook_endpoints.enabled as enabled',
            'tenants.slug as tenant_slug',
            'organizations.slug as org_slug',
        ])
        .orderBy('webhook_endpoints.created_at', 'desc')
        .execute()
    return rows.map((r) => ({
        id: r.id,
        url: r.url,
        eventKinds: r.event_kinds as string[],
        enabled: r.enabled,
        tenantSlug: r.tenant_slug,
        orgSlug: r.org_slug,
    }))
}

export interface WorldDelivery {
    id: string
    endpointId: string
    endpointUrl: string
    eventKind: string
    status: string
    attemptCount: number
    nextAttemptAt: string
    lastError: string | null
    createdAt: string
    deliveredAt: string | null
    tenantSlug: string
    orgSlug: string
}

export async function listDeliveriesForWorld(db: DbPort): Promise<WorldDelivery[]> {
    await db.ready()
    const rows = await db
        .getDb()
        .selectFrom('webhook_deliveries as d')
        .innerJoin('webhook_endpoints as e', 'e.id', 'd.endpoint_id')
        .innerJoin('tenants', 'tenants.id', 'd.tenant_id')
        .innerJoin('organizations', 'organizations.id', 'e.org_id')
        .select([
            'd.id as id',
            'd.endpoint_id as endpoint_id',
            'e.url as endpoint_url',
            'd.event_kind as event_kind',
            'd.status as status',
            'd.attempt_count as attempt_count',
            'd.next_attempt_at as next_attempt_at',
            'd.last_error as last_error',
            'd.created_at as created_at',
            'd.delivered_at as delivered_at',
            'tenants.slug as tenant_slug',
            'organizations.slug as org_slug',
        ])
        .orderBy('d.created_at', 'desc')
        .execute()
    return rows.map((r) => ({
        id: r.id,
        endpointId: r.endpoint_id,
        endpointUrl: r.endpoint_url,
        eventKind: r.event_kind,
        status: r.status,
        attemptCount: r.attempt_count,
        nextAttemptAt: iso(r.next_attempt_at),
        lastError: r.last_error,
        createdAt: iso(r.created_at),
        deliveredAt: r.delivered_at ? iso(r.delivered_at) : null,
        tenantSlug: r.tenant_slug,
        orgSlug: r.org_slug,
    }))
}
