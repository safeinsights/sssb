import { staffOrgSlug } from '@sssb/app-config/abilities'
import { personalData } from '@sssb/app-config/personal-data'
import type { Credential } from '../core/abilities'
import type { AppPersonalData, PersonalDataHookContext, PersonalDataSubject } from '../core/personal-data'
import { canManageOrg, hasStanding } from '../core/roles'
import { backoffDelayMs } from '../core/webhook-events'
import { recordAuditEvent } from '../db/audit'
import {
    claimPersonalDataRequest,
    erasePersonRows,
    getPersonalDataRequest,
    newErasureToken,
    openPersonalDataRequest,
    type PersonalDataRequest,
    type PersonalDataRequestFields,
    type PersonalDataRequestState,
    transitionPersonalDataRequest,
} from '../db/personal-data'
import { eraseInventoryTables } from '../db/personal-data-inventory'
import { auditedRequestOrg, exportsToDrop, tenantOrgs, tenantSlugForId } from '../db/personal-data-lookups'
import type { AuthPort, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { ForbiddenError, NotFoundError, PreconditionFailedError } from '../ports/errors'
import type { StoragePort } from '../ports/storage'
// TYPE-ONLY (erased): the fan-out itself is loaded when a hold is announced to someone (`notifyHold`), so this module
// loads without the server's adapter registry, which `./notify` reaches (through `./defer`) and which refuses to load
// outside a server: the conformance suite's `personal-data` check runs the service in every app's unit tests.
import type { NotifyDeps } from './notify'

/**
 * The personal-data request service (safeinsights/sssb#101, ADR-0016): opening, approving, pausing, resuming and
 * cancelling a person's erasure, and running it.
 *
 * WHO MAY ACT is decided by the caller, as `sendOrgInvite` (./invite.ts) leaves it to its route: each function takes an
 * actor the caller has ALREADY authorized (`authorize(user, orgId, 'erase', { type: 'User', … })` for a person's own
 * request, `'approve'`, `'pause'`, `'resume'` or `'cancel'` on a `PersonalDataRequest`), and its dependencies
 * explicitly, so a test or the conformance check can hand it fakes.
 *
 * NO STEP RUNS INSIDE A REQUEST FUNCTION. `requestErasure`, `approveRequest`, `pauseRequest`, `resumeRequest` and
 * `cancelRequest` only move a request's state. `runPersonalDataRequest` does the work, called by the scheduled tick's
 * drain (`runDuePersonalDataRequests`, ../db/personal-data-drain.ts) for every due request, and by a route after its
 * response if it likes (a hold of 0 days is due at once): a route's 30-second budget is not an erasure's, and a hold of
 * 0 must not erase during the request that asked for it.
 *
 * THE LIFE OF AN ERASURE. `requested` (a person's own request, under `selfErase: 'request'`, waiting for an operator)
 * → `held` until `hold_until` (the app's `holdDays`; the person and the operators can cancel, a team admin can pause)
 * → `running` → `settling` (15 minutes) → `done`. Off that path: `paused` (until an operator resumes or cancels it),
 * `blocked` (the app's precheck said not yet; retried with a backoff), `cancelled`.
 *
 * AUDIT. Every move is recorded on the subject `PersonalDataRequest`, by the request's id. The actor is whoever acted,
 * except that the person themselves is recorded as the request's pseudonym (findable with the key, never their id), and
 * a move the tick makes is recorded as the pseudonym of a request the person started, or else as the operator who
 * started it. The org (`audit_events.org_id` is NOT NULL) is the one the request was opened from (`orgId`, the acting
 * session's active org); every later event of the request uses the org of its `-requested` event.
 */

/** The auth port's methods the service uses. */
export type PersonalDataAuth = Pick<
    AuthPort,
    'findAccount' | 'revokeInvites' | 'removeFromOrgs' | 'deleteAccount' | 'listMembers'
>

/** What a run needs besides the database. */
export interface PersonalDataRunDeps {
    auth: PersonalDataAuth
    /**
     * Where a finished export's copy is stored, to remove it when the person is erased. Null (or a port that answers
     * that it is absent) when the deployment has no storage (`ports.storage: 'none'`), which then holds no copy.
     */
    storage?: StoragePort | null | undefined
    /** The app's inventory; the seam's `personalData` (`@sssb/app-config/personal-data`) unless a test passes one. */
    inventory?: AppPersonalData | undefined
}

/** What a request function needs. */
export interface PersonalDataDeps extends PersonalDataRunDeps {
    db: DbPort
    /**
     * The notification fan-out's dependencies (`makeNotifyDeps()` from `@sssb/kit/server-lib/notify-deps`), for the
     * notices sent while an erasure is held. Null or absent: nobody is notified (a test, the conformance check).
     */
    notify?: NotifyDeps | null | undefined
}

/**
 * Who acted, already authorized by the caller. `credential` is what they proved themselves with (a session's
 * `{ kind: 'session', id: null }`), recorded on the audit row; absent, the row records none.
 */
export interface PersonalDataActor {
    userId: string
    credential?: Credential | null | undefined
}

/** The audit verbs of an erasure's life (`@sssb/kit/db/audit`). */
const VERB = {
    requested: 'personal-data.erasure-requested',
    held: 'personal-data.erasure-held',
    paused: 'personal-data.erasure-paused',
    resumed: 'personal-data.erasure-resumed',
    erased: 'personal-data.erased',
    cancelled: 'personal-data.erasure-cancelled',
} as const

/** A code the request table accepts (`pause_reason`, `last_error`). */
const CODE = /^[a-z0-9._-]{1,64}$/

/** How long after the first pass the settle pass runs: longer than a session token lives (ADR-0016). */
export const PERSONAL_DATA_SETTLE_MS = 15 * 60_000

const DAY_MS = 86_400_000

const inventoryOf = (deps: PersonalDataRunDeps): AppPersonalData => deps.inventory ?? personalData

/** The hold's end for an approval at `now`: `holdDays` whole days later. */
function holdEnd(inventory: AppPersonalData, now: Date): Date {
    const { holdDays } = inventory.policy
    if (!Number.isInteger(holdDays) || holdDays < 0) {
        throw new Error(
            `SSSB personal data: policy.holdDays must be a whole number of days, 0 or more (got ${holdDays})`,
        )
    }
    return new Date(now.getTime() + holdDays * DAY_MS)
}

/** The request, or NotFoundError when the tenant has no such erase request. */
async function eraseRequest(db: DbPort, tenantId: string, requestId: string): Promise<PersonalDataRequest> {
    const request = await getPersonalDataRequest(db, tenantId, requestId)
    if (!request || request.kind !== 'erase') throw new NotFoundError('no such erase request')
    return request
}

/**
 * Moves an erase request, or throws: NotFoundError when there is no such request, PreconditionFailedError (a route
 * answers 409) when it is not in one of the states `from` names, someone else having moved it first included. Losing a
 * race is never a silent success.
 */
async function move(
    db: DbPort,
    tenantId: string,
    requestId: string,
    from: readonly PersonalDataRequestState[],
    to: PersonalDataRequestState,
    fields?: PersonalDataRequestFields,
): Promise<PersonalDataRequest> {
    const current = await eraseRequest(db, tenantId, requestId)
    if (from.includes(current.state)) {
        const moved = await transitionPersonalDataRequest(db, tenantId, requestId, {
            from,
            to,
            ...(fields && { fields }),
        })
        if (moved) return moved
    }
    const after = await getPersonalDataRequest(db, tenantId, requestId)
    throw new PreconditionFailedError(
        `SSSB personal data: the request is ${after?.state ?? 'gone'}, so it cannot move from ${from.join(' or ')} to ${to}`,
    )
}

/** Whether the person started the request themselves (after `done`, the pseudonym stands in their place). */
function selfStarted(request: PersonalDataRequest): boolean {
    return (
        (request.subjectUserId !== null && request.requestedBy === request.subjectUserId) ||
        (request.pseudonym !== null && request.requestedBy === request.pseudonym)
    )
}

/** Who an audit row names: the actor, the person as the pseudonym, or for the tick, whoever started the request. */
function auditActor(
    request: PersonalDataRequest,
    actor: PersonalDataActor | null,
): { actorUserId: string; credential: Credential | null } {
    if (actor === null) {
        return {
            actorUserId: selfStarted(request) ? (request.pseudonym ?? request.requestedBy) : request.requestedBy,
            credential: null,
        }
    }
    const isSubject = request.subjectUserId !== null && actor.userId === request.subjectUserId
    return {
        actorUserId: isSubject ? (request.pseudonym ?? actor.userId) : actor.userId,
        credential: actor.credential ?? null,
    }
}

/**
 * The org a request's events are recorded in: that of its `-requested` event. A request opened without one (by a
 * later slice's replay) falls back to the tenant's operator org, or its first org.
 */
async function requestOrg(db: DbPort, tenantId: string, requestId: string): Promise<string> {
    const audited = await auditedRequestOrg(db, tenantId, requestId, VERB.requested)
    if (audited) return audited
    const orgs = await tenantOrgs(db, tenantId)
    const org = orgs.find((o) => o.slug === staffOrgSlug) ?? orgs[0]
    if (!org) throw new Error('SSSB personal data: the tenant has no org to record the event in')
    return org.id
}

async function audit(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    verb: (typeof VERB)[keyof typeof VERB],
    actor: PersonalDataActor | null,
    options: { orgId?: string; detail?: Record<string, string | number | boolean> } = {},
): Promise<void> {
    await recordAuditEvent(db, {
        tenantId,
        orgId: options.orgId ?? (await requestOrg(db, tenantId, request.id)),
        ...auditActor(request, actor),
        action: verb,
        subjectType: 'PersonalDataRequest',
        subjectId: request.id,
        ...(options.detail && { detail: options.detail }),
    })
}

/**
 * Tells who the app's `notifyDuringHold` names that the person's erasure is held: under `team-admins`, the admins of
 * every team of the tenant the person is an active member of, and the operators; under `operators`, the operators
 * only; under `none`, nobody. The operators are the active members of the tenant's operator org (`staffOrgSlug`) with
 * standing, who wield `manageAll` acting there (`abilityActorFromUser`). Neither the person nor whoever made the move is
 * told, and each recipient once, in the first of the orgs (by slug) that names them. Best-effort, as every notification is: a failure is swallowed, since the move it reports has
 * committed. Returns how many were notified.
 */
async function notifyHold(
    deps: PersonalDataDeps,
    tenantId: string,
    request: PersonalDataRequest,
    holdUntil: Date,
    actorUserId: string,
): Promise<number> {
    const policy = inventoryOf(deps).policy.notifyDuringHold
    const subjectId = request.subjectUserId
    if (policy === 'none' || !deps.notify || subjectId === null) return 0
    try {
        const recipients = new Map<string, { orgId: string; member: Membership }>()
        for (const org of await tenantOrgs(deps.db, tenantId)) {
            const operators = org.slug === staffOrgSlug
            if (!operators && policy !== 'team-admins') continue
            const members = await deps.auth.listMembers(org.slug)
            const active = members.filter((m) => m.status === 'active' && m.id !== subjectId && m.id !== actorUserId)
            const chosen = [
                ...(policy === 'team-admins' && members.some((m) => m.status === 'active' && m.id === subjectId)
                    ? active.filter((m) => canManageOrg(m.role))
                    : []),
                ...(operators ? active.filter((m) => hasStanding(m.role)) : []),
            ]
            for (const member of chosen) {
                if (!recipients.has(member.id)) recipients.set(member.id, { orgId: org.id, member })
            }
        }
        const payload = {
            requestId: request.id,
            email: request.subjectEmails?.[0] ?? '',
            holdUntil: holdUntil.toISOString().slice(0, 10),
        }
        let notified = 0
        const { notifyMember } = await import('./notify')
        for (const { orgId, member } of recipients.values()) {
            const reached = await notifyMember(deps.notify, {
                members: [member],
                tenantId,
                orgId,
                recipientUserId: member.id,
                kind: 'personal-data.erasure-held',
                payload,
            })
            if (reached) notified += 1
        }
        return notified
    } catch {
        return 0
    }
}

/** Holds an erase request: it has moved into `held`; record it and send the hold's notices. */
async function announceHold(
    deps: PersonalDataDeps,
    tenantId: string,
    request: PersonalDataRequest,
    actor: PersonalDataActor,
    orgId?: string,
): Promise<void> {
    await audit(deps.db, tenantId, request, VERB.held, actor, orgId === undefined ? {} : { orgId })
    if (request.holdUntil !== null) {
        await notifyHold(deps, tenantId, request, new Date(request.holdUntil), actor.userId)
    }
}

/** The input of {@link requestErasure}. */
export interface RequestErasureInput {
    tenantId: string
    /** The tenant's slug, as the session carries it: the auth port finds the person by it. */
    tenantSlug: string
    /** The acting session's active org: the org every event of the request is recorded in. */
    orgId: string
    actor: PersonalDataActor
    /**
     * `self`: the person asks to be erased (the actor must be the subject), under the app's `selfErase`; `operator`: an
     * operator (`manageAll`) erases someone, whatever `selfErase` says.
     */
    by: 'self' | 'operator'
    subjectUserId: string
    /** The request's time: the hold is counted from it. Now unless a test passes its own. */
    now?: Date | undefined
}

/**
 * Opens an erasure of a person, or converges on the one already open (`created: false`, unchanged: a double click, two
 * operators at once). The person must be one the auth port finds in the tenant (verified addresses only); NotFoundError
 * otherwise. Both replacements are minted here, so the first event can already name the pseudonym.
 *
 * - The person's own request under `selfErase: 'none'` is refused (ForbiddenError), as is a `self` request whose actor
 *   is not the subject.
 * - Their own request under `selfErase: 'request'` waits, `requested`, for an operator's `approveRequest`.
 * - Under `immediate`, and an operator's request always, it is `held` for `holdDays` days at once: the
 *   `-requested` and `-held` events, and the hold's notices.
 *
 * Nothing is erased here: `runPersonalDataRequest` does that once the hold is over.
 */
export async function requestErasure(
    deps: PersonalDataDeps,
    input: RequestErasureInput,
): Promise<{ request: PersonalDataRequest; created: boolean }> {
    const inventory = inventoryOf(deps)
    const self = input.by === 'self'
    if (self && input.actor.userId !== input.subjectUserId) {
        throw new ForbiddenError('a person may ask only for their own erasure')
    }
    if (self && inventory.policy.selfErase === 'none') {
        throw new ForbiddenError('this app does not let a person erase themselves')
    }
    const now = input.now ?? new Date()
    const account = await deps.auth.findAccount(input.tenantSlug, { id: input.subjectUserId })
    if (!account) throw new NotFoundError('no such person in this tenant')
    const held = !(self && inventory.policy.selfErase === 'request')
    const holdUntil = held ? holdEnd(inventory, now) : null
    const { request, created } = await openPersonalDataRequest(deps.db, input.tenantId, {
        kind: 'erase',
        subjectUserId: account.id,
        subjectEmails: [...new Set(account.emails.map((email) => email.toLowerCase()))],
        requestedBy: input.actor.userId,
        state: held ? 'held' : 'requested',
        pseudonym: newErasureToken(),
        unlinked: newErasureToken(),
        ...(holdUntil && { holdUntil, nextRunAt: holdUntil }),
    })
    if (!created) return { request, created }
    await audit(deps.db, input.tenantId, request, VERB.requested, input.actor, {
        orgId: input.orgId,
        detail: { by: input.by },
    })
    if (held) await announceHold(deps, input.tenantId, request, input.actor, input.orgId)
    return { request, created }
}

/** The input every later move takes. */
export interface PersonalDataMoveInput {
    tenantId: string
    requestId: string
    actor: PersonalDataActor
}

/**
 * An operator approves a person's own request: `requested` → `held` for `holdDays` days from now, the `-held` event and
 * the hold's notices. PreconditionFailedError when it is not `requested`.
 */
export async function approveRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & { now?: Date | undefined },
): Promise<PersonalDataRequest> {
    const holdUntil = holdEnd(inventoryOf(deps), input.now ?? new Date())
    const moved = await move(deps.db, input.tenantId, input.requestId, ['requested'], 'held', {
        holdUntil,
        nextRunAt: holdUntil,
    })
    await announceHold(deps, input.tenantId, moved, input.actor)
    return moved
}

/**
 * Pauses a request before it runs (`requested` or `held` → `paused`), with a reason code (`^[a-z0-9._-]{1,64}$`, such
 * as `handover`; ForbiddenError otherwise), and records `-paused`. A paused request waits for `resumeRequest` or
 * `cancelRequest`. PreconditionFailedError when it is in neither state.
 */
export async function pauseRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & { reason: string },
): Promise<PersonalDataRequest> {
    if (!CODE.test(input.reason)) throw new ForbiddenError('a pause reason is a short code: a-z, 0-9, ".", "_", "-"')
    const moved = await move(deps.db, input.tenantId, input.requestId, ['requested', 'held'], 'paused', {
        pauseReason: input.reason,
    })
    await audit(deps.db, input.tenantId, moved, VERB.paused, input.actor, { detail: { reason: input.reason } })
    return moved
}

/**
 * Resumes a paused request where it was: `held`, keeping its `hold_until` (a hold that has run out meanwhile is due at
 * the next tick), or `requested` when it was paused before anyone approved it (it has no hold yet). Records
 * `-resumed`. PreconditionFailedError when it is not `paused`.
 */
export async function resumeRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput,
): Promise<PersonalDataRequest> {
    const current = await eraseRequest(deps.db, input.tenantId, input.requestId)
    const to = current.holdUntil === null ? 'requested' : 'held'
    const moved = await move(deps.db, input.tenantId, input.requestId, ['paused'], to, {
        pauseReason: null,
        nextRunAt: current.holdUntil,
    })
    await audit(deps.db, input.tenantId, moved, VERB.resumed, input.actor, { detail: { to } })
    return moved
}

/**
 * Cancels a request that has not started erasing (`requested`, `held`, `paused` or `blocked` → `cancelled`) and records
 * `-cancelled`. One that is `running` or `settling` cannot be cancelled: PreconditionFailedError, as for any other
 * state.
 */
export async function cancelRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput,
): Promise<PersonalDataRequest> {
    const moved = await move(
        deps.db,
        input.tenantId,
        input.requestId,
        ['requested', 'held', 'paused', 'blocked'],
        'cancelled',
        { nextRunAt: null },
    )
    await audit(deps.db, input.tenantId, moved, VERB.cancelled, input.actor)
    return moved
}

/** How a run ended. */
export type PersonalDataRunOutcome =
    /** Nothing to do: no such erase request, not due, or another run claimed it first. */
    | { outcome: 'skipped'; state: PersonalDataRequestState | null }
    /** The app's precheck said not yet: `blocked`, retried after a backoff. */
    | { outcome: 'blocked'; reason: string }
    /** The app's erase hook is not finished: the request stays where it was, resumed after a backoff. */
    | { outcome: 'pending'; state: PersonalDataRequestState }
    /** The first pass is done: `settling`, the settle pass due in 15 minutes. */
    | { outcome: 'settling' }
    /** The settle pass is done: `done`, the `-erased` event recorded. */
    | { outcome: 'done' }
    /** A step threw: the request stays where it was, with the step's code in `last_error`, backed off. */
    | { outcome: 'failed'; state: PersonalDataRequestState; code: string }

/** Whether a request is due at `now`: a held one once its hold is over, any other by its next run. */
function isDue(request: PersonalDataRequest, now: Date): boolean {
    if (request.state === 'held') return request.holdUntil !== null && Date.parse(request.holdUntil) <= now.getTime()
    if (request.state === 'running' || request.state === 'blocked' || request.state === 'settling') {
        return request.nextRunAt === null || Date.parse(request.nextRunAt) <= now.getTime()
    }
    return false
}

/** When a request that has failed `attempts` times runs again: the webhook deliveries' backoff (1m, 5m, 30m, 2h, 6h). */
const backoff = (now: Date, attempts: number): Date => new Date(now.getTime() + backoffDelayMs(attempts))

/**
 * Removes a finished export's copy from storage. Nothing to do when the deployment has no storage: it holds no copy.
 */
async function deleteCopy(storage: StoragePort | null | undefined, key: string): Promise<void> {
    if (!storage) return
    try {
        await storage.delete([key])
    } catch (error) {
        // `ports.storage: 'none'` (an absent port) stores nothing, so there is nothing to delete.
        if (error instanceof Error && error.name === 'AbsentPortError') return
        throw error
    }
}

/** Step 2: the person's open exports are cancelled, and a finished one's copy is deleted and the export expired. */
async function dropExports(db: DbPort, tenantId: string, userId: string, deps: PersonalDataRunDeps): Promise<void> {
    for (const found of await exportsToDrop(db, tenantId, userId)) {
        if (found.state === 'done') {
            if (found.artifactKey !== null) await deleteCopy(deps.storage, found.artifactKey)
            await transitionPersonalDataRequest(db, tenantId, found.id, {
                from: 'done',
                to: 'expired',
                fields: { artifactKey: null },
            })
        } else {
            await transitionPersonalDataRequest(db, tenantId, found.id, { from: found.state, to: 'cancelled' })
        }
    }
}

/** A step's error code, recorded in `last_error`: never the error's own message, which may name the person. */
type StepCode =
    | 'subject'
    | 'precheck'
    | 'step-2.exports'
    | 'step-3.auth'
    | 'step-4.inventory'
    | 'step-4.hook'
    | 'step-5.framework'
    | 'step-6.account'
    | 'finish'

/**
 * Runs an erase request once, if it is due at `now`: a `held` one whose hold is over, or a `running`, `blocked` or
 * `settling` one whose next run has come. It claims the request first (a held one by moving it to `running`), so a
 * request two callers run at once runs once. The steps, each idempotent:
 *
 * 1. the app's `precheck`: not ok → `blocked`, `last_error` its reason, attempts + 1, backed off; a later run that
 *    passes it goes on, `running`;
 * 2. the person's exports dropped: open ones cancelled, a finished one's copy deleted and the export expired;
 * 3. the person removed from the tenant's orgs (`auth.removeFromOrgs`), and every invitation to each of their addresses
 *    revoked (`auth.revokeInvites`), the orgs read from the tenant's own `organizations` rows;
 * 4. the inventory's tables (`eraseInventoryTables`), then the app's `erase` hook (`pending` → resumed after a
 *    backoff, the request unchanged);
 * 5. the framework's tables (`erasePersonRows`);
 * 6. the provider's account (`auth.deleteAccount`), on the first pass only, and last.
 *
 * The first pass ends `settling`, its settle pass due 15 minutes later, which runs steps 3 to 5 again (a write from a
 * request authenticated just before the erasure) and ends `done`, with the `-erased` event. A step that throws leaves
 * the request where it was, attempts + 1, `last_error` the step's code (`step-3.auth`, never the error's message),
 * and its next run backed off. The person's addresses are those the request holds plus any the provider still has
 * verified for them (added to the request first, since the erasers refuse an address it does not hold).
 */
export async function runPersonalDataRequest(
    db: DbPort,
    tenantId: string,
    requestId: string,
    deps: PersonalDataRunDeps,
    now: Date = new Date(),
): Promise<PersonalDataRunOutcome> {
    const inventory = inventoryOf(deps)
    const found = await getPersonalDataRequest(db, tenantId, requestId)
    if (!found || found.kind !== 'erase' || !isDue(found, now))
        return { outcome: 'skipped', state: found?.state ?? null }
    // Claimed until the backoff of one more failure: a run cut off (the server's limit) runs again then.
    const lease = backoff(now, found.attempts + 1)
    const claimed =
        found.state === 'held'
            ? await transitionPersonalDataRequest(db, tenantId, requestId, {
                  from: 'held',
                  to: 'running',
                  fields: { nextRunAt: lease },
              })
            : await claimPersonalDataRequest(db, tenantId, requestId, { state: found.state, now, leaseUntil: lease })
    if (!claimed) return { outcome: 'skipped', state: found.state }
    let request: PersonalDataRequest = claimed
    const settle = request.state === 'settling'
    // Moves the request within its own state (or on), guarded by the state it is in.
    const update = async (to: PersonalDataRequestState, fields: PersonalDataRequestFields) =>
        transitionPersonalDataRequest(db, tenantId, requestId, { from: request.state, to, fields })
    const failure = { attempts: request.attempts + 1, nextRunAt: backoff(now, request.attempts + 1) }
    let step: StepCode = 'subject'
    try {
        const tenantSlug = await tenantSlugForId(db, tenantId)
        const { subjectUserId: userId, pseudonym, unlinked } = request
        if (!tenantSlug || userId === null || pseudonym === null || unlinked === null) {
            throw new Error('SSSB personal data: the request has no subject or no replacements')
        }
        const account = await deps.auth.findAccount(tenantSlug, { id: userId })
        const held = request.subjectEmails ?? []
        const emails = [...new Set([...held, ...(account?.emails ?? [])].map((email) => email.toLowerCase()))]
        if (emails.length > held.length) {
            const widened = await update(request.state, { subjectEmails: emails })
            if (!widened) return { outcome: 'skipped', state: request.state }
            request = widened
        }
        const input = { userId, emails, pseudonym, unlinked }
        const subject: PersonalDataSubject = { tenantId, tenantSlug, requestId, ...input }
        const context: PersonalDataHookContext = { subject, db, storage: deps.storage ?? null, now }

        if (!settle) {
            step = 'precheck'
            const verdict = inventory.precheck ? await inventory.precheck(context) : { ok: true as const }
            if (!verdict.ok) {
                const reason = CODE.test(verdict.reason) ? verdict.reason : 'precheck'
                const blocked = await update('blocked', { ...failure, lastError: reason })
                return blocked ? { outcome: 'blocked', reason } : { outcome: 'skipped', state: request.state }
            }
            if (request.state === 'blocked') {
                const running = await update('running', { nextRunAt: lease })
                if (!running) return { outcome: 'skipped', state: request.state }
                request = running
            }
            step = 'step-2.exports'
            await dropExports(db, tenantId, userId, deps)
        }

        step = 'step-3.auth'
        const orgSlugs = (await tenantOrgs(db, tenantId)).map((org) => org.slug)
        await deps.auth.removeFromOrgs(tenantSlug, userId, orgSlugs)
        for (const email of emails) await deps.auth.revokeInvites(email, orgSlugs)

        step = 'step-4.inventory'
        await eraseInventoryTables(db, tenantId, input, inventory)
        step = 'step-4.hook'
        if (inventory.erase && (await inventory.erase(context)) === 'pending') {
            const waiting = await update(request.state, { ...failure, lastError: 'step-4.pending' })
            return waiting ? { outcome: 'pending', state: waiting.state } : { outcome: 'skipped', state: request.state }
        }

        step = 'step-5.framework'
        await erasePersonRows(db, tenantId, input)

        if (!settle) {
            step = 'step-6.account'
            await deps.auth.deleteAccount(tenantSlug, userId, orgSlugs)
            step = 'finish'
            const settling = await update('settling', {
                lastError: null,
                nextRunAt: new Date(now.getTime() + PERSONAL_DATA_SETTLE_MS),
            })
            return settling ? { outcome: 'settling' } : { outcome: 'skipped', state: request.state }
        }

        step = 'finish'
        // Recorded before the move: a move that then fails runs the settle pass again and records it twice, which is
        // better than a done erasure with no event. Recorded as the request still names its subject (`auditActor`).
        await audit(db, tenantId, request, VERB.erased, null)
        const done = await update('done', { lastError: null, nextRunAt: null })
        return done ? { outcome: 'done' } : { outcome: 'skipped', state: request.state }
    } catch {
        try {
            await update(request.state, { ...failure, lastError: step })
        } catch {
            // The claim already put the next run at the backoff: the request runs again then.
        }
        return { outcome: 'failed', state: request.state, code: step }
    }
}
