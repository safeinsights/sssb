import { staffOrgSlug } from '@sssb/app-config/abilities'
import { personalData } from '@sssb/app-config/personal-data'
import type { Credential } from '../core/abilities'
import type { AnyAppPersonalData, PersonalDataHookContext, PersonalDataSubject } from '../core/personal-data'
import { canManageOrg, hasStanding } from '../core/roles'
import { backoffDelayMs } from '../core/webhook-events'
import { recordAuditEvent } from '../db/audit'
import {
    claimPersonalDataRequest,
    erasePersonRows,
    getPersonalDataRequest,
    newErasureToken,
    OPEN_PERSONAL_DATA_REQUEST_STATES,
    openPersonalDataRequest,
    type PersonalDataRequest,
    type PersonalDataRequestFields,
    type PersonalDataRequestState,
    transitionPersonalDataRequest,
} from '../db/personal-data'
import { eraseInventoryTables } from '../db/personal-data-inventory'
import {
    auditDetails,
    auditedRequestOrg,
    exportsToDrop,
    tenantOrgs,
    tenantSlugForId,
} from '../db/personal-data-lookups'
import type { AuthPort, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { ForbiddenError, NotFoundError, PreconditionFailedError } from '../ports/errors'
import type { StoragePort } from '../ports/storage'
import {
    type ErasureLogDeps,
    entrySignedWith,
    erasureLogObjectKey,
    readErasureLogEntry,
    writeErasureLogEntry,
} from './erasure-log'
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
 * → `held` until `hold_until` (the app's `holdDays`; the operators can cancel it, and the person if they started it; an
 * operator, or a team admin of one of the person's teams, can pause it, nobody an erasure of themselves) → `running` →
 * `settling` (15 minutes) → `done`. Off that path: `paused` (until an operator resumes or cancels it), `blocked` (the
 * app's precheck said not yet, which it asks only before anything is erased, so a blocked request can still be
 * cancelled; retried with a backoff), `cancelled`.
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
     * Where a finished export's copy is stored, to remove it when the person is erased, and what the app's hooks are
     * handed (`PersonalDataHookContext.storage`). Required, so no caller leaves the app's files behind by forgetting it:
     * `null` only where the app declared storage `none` (`ports.storage: 'none'`; `storageInUse` from
     * `@sssb/kit/adapters` says which), which then holds no copy and no file.
     */
    storage: StoragePort | null
    /** The app's inventory; the seam's `personalData` (`@sssb/app-config/personal-data`) unless a test passes one. */
    inventory?: AnyAppPersonalData | undefined
    /**
     * The notification fan-out's dependencies (`makeNotifyDeps()` from `@sssb/kit/server-lib/notify-deps`), for the
     * notices sent when an erasure is held, or a function that builds them when a notice is to go out (the tick's: a
     * run announces a hold only when the request's own announcement never went out). Required, so no caller leaves the
     * notices out by forgetting them: `null` says nobody is notified, and is for a test and the conformance check only.
     */
    notify: NotifyDeps | (() => Promise<NotifyDeps>) | null
    /**
     * The erasure log (./erasure-log.ts): the store and the key the run writes the person's entry with at the end of
     * its first pass, which the replay reads after a backup restore (ADR-0016 decision 7). `erasureLog` from `@sssb/kit/adapters/index` gives it,
     * null exactly where the app declared storage `none`. Required, so no caller ends an erasure unlogged by forgetting
     * it: `null` keeps no log, for a deployment with no storage, a test and the conformance check.
     */
    erasureLog: ErasureLogDeps | null
}

/** What a request function needs. */
export interface PersonalDataDeps extends PersonalDataRunDeps {
    db: DbPort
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
    replayed: 'personal-data.erasure-replayed',
} as const

/** Who the replay after a backup restore is, as a request's `requested_by` and its events' actor. */
export const ERASURE_REPLAY_ACTOR = 'system:erasure-replay'

/** A code the request table accepts (`pause_reason`, `last_error`). */
const CODE = /^[a-z0-9._-]{1,64}$/

/** How long after the first pass the settle pass runs: longer than a session token lives (ADR-0016). */
export const PERSONAL_DATA_SETTLE_MS = 15 * 60_000

/**
 * How long after a hold started a missing `-held` event (and after a request opened, a missing `-requested`) is taken
 * for the work of the call still announcing it, not of one that failed: until then, the run does not repair it. The run
 * is the only repairer (`runPersonalDataRequest`); a request function never repairs.
 */
export const PERSONAL_DATA_ANNOUNCE_GRACE_MS = 60_000

/** Whether `since` (epoch milliseconds) is no more than `PERSONAL_DATA_ANNOUNCE_GRACE_MS` before `now`. */
const inGrace = (since: number, now: Date): boolean => since >= now.getTime() - PERSONAL_DATA_ANNOUNCE_GRACE_MS

/** At most this many member lists are asked of the provider at once, however many teams the tenant has. */
const MEMBER_LISTS_AT_ONCE = 4

/**
 * `fn` over `items`, at most `limit` at a time, the results in the items' order. The first failure throws, and no item
 * starts after it (those already started run on, unawaited).
 */
async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = []
    let next = 0
    let failed = false
    const worker = async (): Promise<void> => {
        while (!failed && next < items.length) {
            const index = next
            next += 1
            try {
                results[index] = await fn(items[index] as T)
            } catch (error) {
                failed = true
                throw error
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
    return results
}

const DAY_MS = 86_400_000

const inventoryOf = (deps: PersonalDataRunDeps): AnyAppPersonalData => deps.inventory ?? personalData

/**
 * When a held request's hold started (epoch milliseconds): `holdDays` before its end, since whoever set the end (the
 * creating start, the approval, the run's restart) counted it from then; never before the request opened. Exact while
 * the app's `holdDays` is the one the hold was counted with.
 */
function holdStart(request: PersonalDataRequest, inventory: AnyAppPersonalData): number {
    const opened = Date.parse(request.createdAt)
    if (request.holdUntil === null) return opened
    return Math.max(opened, Date.parse(request.holdUntil) - inventory.policy.holdDays * DAY_MS)
}

/** The hold's end for an approval at `now`: `holdDays` whole days later. */
function holdEnd(inventory: AnyAppPersonalData, now: Date): Date {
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
 * The org a request's events are recorded in: that of its `-requested` event. A request that has none (opened by a
 * later slice's replay, or by a start that failed before recording it) falls back to the tenant's operator org, or its
 * first org; so does the `-requested` event a later move or the run then writes for it (`recordMissingStart`), unless
 * its caller names the org.
 */
async function requestOrg(db: DbPort, tenantId: string, requestId: string): Promise<string> {
    const audited = await auditedRequestOrg(db, tenantId, requestId, VERB.requested)
    if (audited) return audited
    const orgs = await tenantOrgs(db, tenantId)
    const org = orgs.find((o) => o.slug === staffOrgSlug) ?? orgs[0]
    if (!org) throw new Error('SSSB personal data: the tenant has no org to record the event in')
    return org.id
}

/** Whether the request has an event `verb` recorded: `-held` is the mark that the hold's notices went out. */
async function recorded(
    db: DbPort,
    tenantId: string,
    requestId: string,
    verb: (typeof VERB)[keyof typeof VERB],
): Promise<boolean> {
    return (await auditedRequestOrg(db, tenantId, requestId, verb)) !== null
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
 * standing, who wield `manageAll` acting there (`abilityActorFromUser`). Neither the person nor `actorUserId` (whoever
 * made the move; for the run's repair, whoever started the request) is told, and each recipient once, in the first of
 * the orgs (by slug) that names them. The notice names the person by
 * the address the recipient already sees when the erasure erases it: theirs in that org's member list if the request
 * holds it, else (and for an operator when the person is not in the operator org) the request's first address.
 *
 * NOT best-effort: a failure (listing the members, or a notice the fan-out could not deliver) throws, so the `-held`
 * event, written after this, is never recorded while a notice that was due did not go out, and the run announces it
 * again once `PERSONAL_DATA_ANNOUNCE_GRACE_MS` has passed (`runPersonalDataRequest`). A recipient told before the
 * failure is then told twice. Under `none`, with `notify: null`, or with nobody to tell, it sends nothing and the
 * `-held` event is still written. Returns how many were notified.
 */
async function notifyHold(
    db: DbPort,
    deps: PersonalDataRunDeps,
    tenantId: string,
    request: PersonalDataRequest,
    holdUntil: Date,
    actorUserId: string | null,
): Promise<number> {
    // Checked at run time too: a caller outside the type checker that leaves `notify` out must not get a hold marked
    // announced that nobody was told about.
    if (deps.notify === undefined) throw new Error('SSSB personal data: `notify` is required (null: nobody is told)')
    const policy = inventoryOf(deps).policy.notifyDuringHold
    const subjectId = request.subjectUserId
    if (policy === 'none' || !deps.notify || subjectId === null) return 0
    const erased = request.subjectEmails ?? []
    const orgs = (await tenantOrgs(db, tenantId)).filter((org) => org.slug === staffOrgSlug || policy === 'team-admins')
    // A few teams at once (the tick's window is not spent one provider call after another, nor the provider's rate limit
    // on a tenant of many teams); the first failure throws.
    const lists = await mapBounded(orgs, MEMBER_LISTS_AT_ONCE, (org) => deps.auth.listMembers(org.slug))
    const recipients = new Map<string, { orgId: string; member: Membership; email: string }>()
    for (const [i, org] of orgs.entries()) {
        const operators = org.slug === staffOrgSlug
        const members = lists[i] ?? []
        const subject = members.find((m) => m.status === 'active' && m.id === subjectId)
        const active = members.filter((m) => m.status === 'active' && m.id !== subjectId && m.id !== actorUserId)
        const chosen = [
            ...(policy === 'team-admins' && subject ? active.filter((m) => canManageOrg(m.role)) : []),
            ...(operators ? active.filter((m) => hasStanding(m.role)) : []),
        ]
        // Only an address the erasure erases: the member list's identifier may be one it does not hold (a username, a
        // phone, a primary address changed since), which the notice would then keep after the person is gone.
        const listed = subject?.email.toLowerCase()
        const email = listed !== undefined && erased.includes(listed) ? listed : (erased[0] ?? '')
        for (const member of chosen) {
            if (!recipients.has(member.id)) recipients.set(member.id, { orgId: org.id, member, email })
        }
    }
    if (recipients.size === 0) return 0
    const notifyDeps = typeof deps.notify === 'function' ? await deps.notify() : deps.notify
    const { notifyMember } = await import('./notify')
    const until = holdUntil.toISOString().slice(0, 10)
    for (const { orgId, member, email } of recipients.values()) {
        // `notifyMember` swallows its own failure and answers false; the member is the active one it was handed, so
        // false means the notice was not sent.
        const reached = await notifyMember(notifyDeps, {
            members: [member],
            tenantId,
            orgId,
            recipientUserId: member.id,
            kind: 'personal-data.erasure-held',
            payload: { requestId: request.id, email, holdUntil: until },
        })
        if (!reached) throw new Error('SSSB personal data: a notice of the hold could not be sent')
    }
    return recipients.size
}

/**
 * Announces a hold: the hold's notices, THEN the `-held` event, the mark that they went out. A failure in either
 * throws, and leaves the request held without the event: a retry of the call returns the request as it is, and the run
 * announces it once the grace is over (`runPersonalDataRequest`), never erasing it before.
 */
async function announceHold(
    deps: PersonalDataDeps,
    tenantId: string,
    request: PersonalDataRequest,
    actor: PersonalDataActor | null,
    orgId?: string,
): Promise<void> {
    if (request.holdUntil !== null) {
        await notifyHold(deps.db, deps, tenantId, request, new Date(request.holdUntil), actor?.userId ?? null)
    }
    await audit(deps.db, tenantId, request, VERB.held, actor, orgId === undefined ? {} : { orgId })
}

/**
 * Records the request's `-requested` event if it has none, as whoever started it (`auditActor` with no actor: the
 * person as the pseudonym, `by: 'self'`; else the operator), in `orgId`, else the org `requestOrg` falls back to: the
 * start that opened the request failed before recording it.
 */
async function recordMissingStart(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    orgId?: string,
): Promise<void> {
    if (await recorded(db, tenantId, request.id, VERB.requested)) return
    await audit(db, tenantId, request, VERB.requested, null, {
        ...(orgId !== undefined && { orgId }),
        detail: { by: selfStarted(request) ? 'self' : 'operator' },
    })
}

/**
 * The work of the call whose guarded `requested → held` move won (`approveRequest`, or an operator's start of the
 * person's own request), and of no other: a `-requested` the person's start failed to record, the hold's notices, then
 * `-held` as `actor`. A failure throws to the caller; what is left undone, the run repairs.
 */
async function announceApproval(
    deps: PersonalDataDeps,
    tenantId: string,
    moved: PersonalDataRequest,
    actor: PersonalDataActor,
    orgId?: string,
): Promise<void> {
    await recordMissingStart(deps.db, tenantId, moved, orgId)
    await announceHold(deps, tenantId, moved, actor)
}

/** The input of {@link requestErasure}. */
export interface RequestErasureInput {
    /** The tenant: the auth port finds the person by its slug, read from the tenant's own row. */
    tenantId: string
    /** The acting session's active org, one of the tenant's: the org every event of the request is recorded in. */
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
 * Opens an erasure of a person, or converges on the one already open (`created: false`: a double click, two operators
 * at once, the retry of a call that failed, an operator starting what the person asked for). The person must be one the
 * auth port finds in the tenant (verified addresses only); NotFoundError otherwise, as for a tenant that does not
 * exist; an `orgId` that is not one of the tenant's is refused (ForbiddenError). Both replacements are minted here, so the first event can already name the
 * pseudonym.
 *
 * - The person's own request under `selfErase: 'none'` is refused (ForbiddenError), as is a `self` request whose actor
 *   is not the subject.
 * - Their own request under `selfErase: 'request'` waits, `requested`, for an operator's `approveRequest`.
 * - Under `immediate`, and an operator's request always, it is `held` for `holdDays` days at once: the
 *   `-requested` event, the hold's notices, then the `-held` event.
 *
 * Converging returns the open request unchanged, and records and sends nothing, with one exception: an operator's start
 * of the person's own `requested` request approves it, as `approveRequest` does (held from `now`; a `-requested` the
 * person's start failed to record, as theirs; the notices; `-held` as the operator), when its move to `held` wins. One
 * whose move lost (another operator came first) returns the request as it now is, if it is still open, and throws
 * PreconditionFailedError if it is not (the person cancelled it meanwhile).
 *
 * Only the call that wins a move writes. A failure after it (an event, a notice) throws to the caller, and a retry
 * repairs nothing: it finds the request open and returns it. The run repairs it (`runPersonalDataRequest`).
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
    const tenantSlug = await tenantSlugForId(deps.db, input.tenantId)
    if (!tenantSlug) throw new NotFoundError('no such tenant')
    if (!(await tenantOrgs(deps.db, input.tenantId)).some((org) => org.id === input.orgId)) {
        throw new ForbiddenError("the org is not one of the tenant's")
    }
    const account = await deps.auth.findAccount(tenantSlug, { id: input.subjectUserId })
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
        createdAt: now,
        ...(holdUntil && { holdUntil, nextRunAt: holdUntil }),
    })
    if (created) {
        await audit(deps.db, input.tenantId, request, VERB.requested, input.actor, {
            orgId: input.orgId,
            detail: { by: input.by },
        })
        if (request.state === 'held') await announceHold(deps, input.tenantId, request, input.actor, input.orgId)
        return { request, created }
    }
    if (request.state !== 'requested' || self) return { request, created }
    // An operator's start of the person's own request approves it. A converged request's events are recorded in the org
    // of its `-requested` one (this caller's, if the person's start failed to record it).
    const until = holdEnd(inventory, now)
    const moved = await transitionPersonalDataRequest(deps.db, input.tenantId, request.id, {
        from: ['requested'],
        to: 'held',
        fields: { holdUntil: until, nextRunAt: until },
    })
    if (!moved) {
        // Another move came first (another operator's start or approval, a pause): converge on where it is now, and leave
        // its announcement to the call that made it. A request that is no longer open (the person cancelled it) is not
        // this start's to return.
        const after = await getPersonalDataRequest(deps.db, input.tenantId, request.id)
        if (!after || !(OPEN_PERSONAL_DATA_REQUEST_STATES as readonly string[]).includes(after.state)) {
            throw new PreconditionFailedError(
                `SSSB personal data: the request is ${after?.state ?? 'gone'}, so it cannot be started`,
            )
        }
        return { request: after, created: false }
    }
    await announceApproval(deps, input.tenantId, moved, input.actor, input.orgId)
    return { request: moved, created: false }
}

/** The input every later move takes. */
export interface PersonalDataMoveInput {
    tenantId: string
    requestId: string
    actor: PersonalDataActor
}

/**
 * An operator approves a person's own request: `requested` → `held` for `holdDays` days from now, then (only the
 * approval whose move won) a `-requested` the person's start failed to record, the hold's notices, and the `-held`
 * event; a failure throws, and the run announces the hold once the grace is over. A request already `held` is returned
 * unchanged, announced or not (another approval came first, or this one's retry). PreconditionFailedError in any other
 * state.
 */
export async function approveRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & { now?: Date | undefined },
): Promise<PersonalDataRequest> {
    const current = await eraseRequest(deps.db, input.tenantId, input.requestId)
    if (current.state === 'requested') {
        const holdUntil = holdEnd(inventoryOf(deps), input.now ?? new Date())
        const moved = await transitionPersonalDataRequest(deps.db, input.tenantId, input.requestId, {
            from: ['requested'],
            to: 'held',
            fields: { holdUntil, nextRunAt: holdUntil },
        })
        if (moved) {
            await announceApproval(deps, input.tenantId, moved, input.actor)
            return moved
        }
    }
    const after = current.state === 'requested' ? await eraseRequest(deps.db, input.tenantId, input.requestId) : current
    if (after.state === 'held') return after
    throw new PreconditionFailedError(
        `SSSB personal data: the request is ${after.state}, so it cannot move from requested to held`,
    )
}

/** Who pauses: an operator, or a team admin acting as one of their teams (`orgId`, the admin's active org). */
export type PauseBy = { by: 'operator' } | { by: 'team-admin'; orgId: string }

/**
 * Pauses a request before it runs, with a reason code (`^[a-z0-9._-]{1,64}$`, such as `handover`; ForbiddenError
 * otherwise), and records `-paused`. A paused request waits for `resumeRequest` or `cancelRequest`. Nobody pauses an
 * erasure of themselves, an operator included: ForbiddenError when the actor is the person (`manageAll` passes an
 * operator's ability check, so the service refuses it here).
 *
 * - An operator pauses a `requested` or `held` one; PreconditionFailedError in any other state.
 * - A team admin pauses only a `held` one, and only as a team of the tenant (`orgId`) the person is an active member
 *   of, as the auth port lists its members: ForbiddenError otherwise. The ability rule checked the admin manages that
 *   org; this checks the person is in it, which the request row cannot say.
 */
export async function pauseRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & { reason: string } & PauseBy,
): Promise<PersonalDataRequest> {
    if (!CODE.test(input.reason)) throw new ForbiddenError('a pause reason is a short code: a-z, 0-9, ".", "_", "-"')
    const current = await eraseRequest(deps.db, input.tenantId, input.requestId)
    if (current.subjectUserId !== null && current.subjectUserId === input.actor.userId) {
        throw new ForbiddenError('nobody may pause the erasure of themselves')
    }
    let from: readonly PersonalDataRequestState[] = ['requested', 'held']
    if (input.by === 'team-admin') {
        if (current.state !== 'held') throw new ForbiddenError('a team admin may pause only a held erasure')
        const org = (await tenantOrgs(deps.db, input.tenantId)).find((candidate) => candidate.id === input.orgId)
        if (!org) throw new ForbiddenError("the org is not one of the tenant's")
        const subject = current.subjectUserId
        const members = await deps.auth.listMembers(org.slug)
        if (subject === null || !members.some((m) => m.status === 'active' && m.id === subject)) {
            throw new ForbiddenError('a team admin may pause only the erasure of a member of their team')
        }
        from = ['held']
    }
    const moved = await move(deps.db, input.tenantId, input.requestId, from, 'paused', {
        pauseReason: input.reason,
    })
    // The winner of a move writes what the start failed to: a request paused for good would otherwise never get one.
    await recordMissingStart(deps.db, input.tenantId, moved)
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
 * Cancels a request that has not started erasing (`requested`, `held`, `paused` or `blocked` → `cancelled`; a request is
 * `blocked` only before anything is erased) and records `-cancelled`. One that is `running` or `settling` cannot be
 * cancelled: PreconditionFailedError, as for any other state.
 *
 * Who may cancel is the caller's ability check alone (`cancel` on the `PersonalDataRequest`: the person only a request
 * they started, while it is `requested` or `held`; an operator any): this function does not look at the actor.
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
    // No run reaches a cancelled request, so its winner records a start that failed to be.
    await recordMissingStart(deps.db, input.tenantId, moved)
    await audit(deps.db, input.tenantId, moved, VERB.cancelled, input.actor)
    return moved
}

/** How a run ended. */
export type PersonalDataRunOutcome =
    /**
     * Nothing to do: no such erase request, not due, another run claimed it first (or since: this run's lease ran out
     * and its write missed), or a held one with no `-held` event whose hold started within
     * `PERSONAL_DATA_ANNOUNCE_GRACE_MS` (its start may still be announcing it; left due).
     */
    | { outcome: 'skipped'; state: PersonalDataRequestState | null }
    /**
     * A held request whose hold was never announced (no `-held` event): its missing `-requested` recorded, announced
     * now, and its hold restarted from now, so it is always counted from a notice that went out. Nothing erased.
     */
    | { outcome: 'announced' }
    /** The app's precheck said not yet: `blocked`, retried after a backoff. */
    | { outcome: 'blocked'; reason: string }
    /** The app's erase hook is not finished: the request stays where it was, resumed after a backoff. */
    | { outcome: 'pending'; state: PersonalDataRequestState }
    /** The first pass is done: `settling`, the settle pass due in 15 minutes. */
    | { outcome: 'settling' }
    /** The settle pass is done: `done`, the `personal-data.erased` event recorded. */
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
    | 'storage'
    | 'announce'
    | 'subject'
    | 'precheck'
    | 'step-2.exports'
    | 'step-3.auth'
    | 'step-4.inventory'
    | 'step-4.hook'
    | 'step-5.framework'
    | 'step-6.account'
    | 'log'
    | 'finish'

/**
 * The person's addresses for a run: those the request holds, less any another account now holds (the provider finds a
 * different account by it: erasing it would touch someone else), plus any the provider still has verified for the
 * person. A lookup that throws fails the run, to be retried: the port throws both when several accounts hold an address
 * and when the provider is unreachable, and dropping an address on a passing error would leave the rows it names.
 */
async function runAddresses(
    auth: PersonalDataAuth,
    tenantSlug: string,
    userId: string,
    stored: readonly string[],
    replayed: boolean,
): Promise<string[]> {
    const kept: string[] = []
    for (const email of stored) {
        const holder = await auth.findAccount(tenantSlug, { email })
        if (holder === null || holder.id === userId) kept.push(email)
    }
    // A replay erases what the restore brought back of the person, by the addresses the log and the restored request
    // name: the provider's present addresses for the account are not the erased person's to take.
    if (replayed) return [...new Set(kept.map((email) => email.toLowerCase()))]
    const account = await auth.findAccount(tenantSlug, { id: userId })
    return [...new Set([...kept, ...(account?.emails ?? [])].map((email) => email.toLowerCase()))]
}

/**
 * Runs an erase request once, if it is due at `now`: a `held` one whose hold is over, or a `running`, `blocked` or
 * `settling` one whose next run has come. It claims the request first (its next run moved to a lease), so a request two
 * callers run at once runs once.
 *
 * THE RUN IS THE ONE REPAIRER of a start whose events or notices failed (a request function never repairs), and only
 * once it has claimed the request. Its writes to the request are fenced on that claim, so of two runs (one whose lease
 * ran out mid-repair, and one that claimed the request since) only the later restarts the hold and records `-held`; the
 * earlier may already have sent its notices (a recipient told twice) or recorded the missing `-requested`, which
 * `recordMissingStart` checks for first:
 *
 * - A `held` request with no `-held` event is not run: its hold was never announced. Within
 *   `PERSONAL_DATA_ANNOUNCE_GRACE_MS` of the hold's start, the call that started it may still be announcing it, so it is
 *   released, due again (`skipped`). After it, its missing `-requested` is recorded (as whoever started it), the hold is
 *   announced (the notices), restarted for `holdDays` from now, and marked `-held` (`announced`).
 * - Any other request it runs gets a missing `-requested` recorded first: a `held` one (it has its `-held`) at once, a
 *   `running`, `blocked` or `settling` one once `PERSONAL_DATA_ANNOUNCE_GRACE_MS` after it opened.
 *
 * The steps, each idempotent:
 *
 * 1. the app's `precheck`, only on a run that starts from `held` or `blocked`, before anything is erased: not ok →
 *    `blocked`, `last_error` its reason, attempts + 1, backed off; ok → `running`. A run that starts from `running`
 *    (one that failed or was cut off after the precheck) or `settling` skips it: an erasure that has started is
 *    finished, so a request is never `blocked` (and cancellable) once step 2 has run;
 * 2. the person's exports dropped: open ones cancelled, a finished one's copy deleted and the export expired;
 * 3. the person removed from the tenant's orgs (`auth.removeFromOrgs`), and every invitation to each of their addresses
 *    revoked (`auth.revokeInvites`), the orgs read from the tenant's own `organizations` rows;
 * 4. the inventory's tables (`eraseInventoryTables`), then the app's `erase` hook (`pending` → resumed after a
 *    backoff, the request unchanged);
 * 5. the framework's tables (`erasePersonRows`);
 * 6. the provider's account (`auth.deleteAccount`), on the first pass only, and last.
 *
 * The first pass then writes the person's entry to the erasure log (`deps.erasureLog`, ./erasure-log.ts; step code
 * `log`) and ends `settling`, its settle pass due 15 minutes later, which runs steps 2 to 5 again (an export or a write
 * from a request authenticated just before the erasure), checks the stored entry is this key's (it never replaces
 * one), and ends `done`, with the `personal-data.erased` event. A run that replays a logged erasure after a backup
 * restore (`replaysLoggedErasure`) skips the provider's half, steps 3 and 6 and the account's present addresses. A step that
 * throws leaves the request where it was, attempts + 1, `last_error` the step's code (`step-3.auth`, never the error's
 * message), and its next run backed off (or, for a held request whose hold this run restarted, due at the hold's end).
 * Before the steps, the codes are `storage` (the run-time guard on `deps.storage`), `announce` (repairing the start)
 * and `subject` (reading the person and their addresses). The person's addresses are those the request holds, less any
 * another account now holds, plus any the provider still has verified for them; the request is updated to that list
 * first, since the erasers refuse an address it does not hold.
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
    // Claimed until the backoff of one more failure: a run cut off (the server's limit) runs again then. Claimed in its
    // own state: a held one moves on only once its precheck passes, so a pause or a cancel meanwhile wins.
    const lease = backoff(now, found.attempts + 1)
    const claimed = await claimPersonalDataRequest(db, tenantId, requestId, {
        state: found.state,
        now,
        leaseUntil: lease,
    })
    if (!claimed) return { outcome: 'skipped', state: found.state }
    let request: PersonalDataRequest = claimed
    const settle = request.state === 'settling'
    const prechecked = request.state === 'held' || request.state === 'blocked'
    // Moves the request within its own state (or on), guarded by the state it is in and fenced on this run's claim: once
    // the lease has run out and another run has claimed the request, this one's writes all miss, so two runs never both
    // restart a hold or move it on.
    let fence: Date | null = lease
    // The hold's end as this run last wrote it: a restarted hold is not due again before it ends.
    let heldUntil = request.holdUntil
    const update = async (to: PersonalDataRequestState, fields: PersonalDataRequestFields) => {
        const moved = await transitionPersonalDataRequest(db, tenantId, requestId, {
            from: request.state,
            to,
            fields,
            ifNextRunAt: fence,
        })
        if (moved) {
            fence = moved.nextRunAt === null ? null : new Date(moved.nextRunAt)
            heldUntil = moved.holdUntil
        }
        return moved
    }
    const failure = { attempts: request.attempts + 1, nextRunAt: backoff(now, request.attempts + 1) }
    let step: StepCode = 'storage'
    try {
        // Checked at run time too: a caller outside the type checker that leaves `storage` out must not have the app's
        // hooks told there is no storage, and leave the person's files behind.
        if (deps.storage === undefined) throw new Error('SSSB personal data: `storage` is required (null: none)')
        if (deps.erasureLog === undefined) {
            throw new Error('SSSB personal data: `erasureLog` is required (null: no log)')
        }
        step = 'announce'
        if (request.state === 'held' && !(await recorded(db, tenantId, requestId, VERB.held))) {
            if (inGrace(holdStart(request, inventory), now)) {
                // The call that started the hold may still be announcing it: released, due again at its end.
                await update('held', { nextRunAt: request.holdUntil ?? now })
                return { outcome: 'skipped', state: request.state }
            }
            await recordMissingStart(db, tenantId, request)
            const holdUntil = holdEnd(inventory, now)
            // Whoever started the request is not told, as the one who makes a move never is.
            await notifyHold(db, deps, tenantId, request, holdUntil, request.requestedBy)
            // Restarted before it is marked: a `-held` whose restart then failed would let the next run erase on a hold
            // counted from before the notices.
            const restarted = await update('held', { holdUntil, nextRunAt: holdUntil, lastError: null })
            if (!restarted) return { outcome: 'skipped', state: request.state }
            await audit(db, tenantId, restarted, VERB.held, null)
            return { outcome: 'announced' }
        }
        // A start that failed to record its `-requested`: a held one has its `-held`, so nothing of its start is still in
        // flight; any other, once the grace after it opened is over.
        if (request.state === 'held' || !inGrace(Date.parse(request.createdAt), now)) {
            await recordMissingStart(db, tenantId, request)
        }

        step = 'subject'

        const tenantSlug = await tenantSlugForId(db, tenantId)
        const { subjectUserId: userId, pseudonym, unlinked } = request
        if (!tenantSlug || userId === null || pseudonym === null || unlinked === null) {
            throw new Error('SSSB personal data: the request has no subject or no replacements')
        }
        const stored = request.subjectEmails ?? []
        // A replay after a backup restore of an erasure that finished once (./personal-data-replay.ts): the provider was
        // not restored, so its half (step 3, step 6, the present addresses) was done then and is not done again.
        const replay = await replaysLoggedErasure(db, tenantId, request, deps.erasureLog, settle)
        // Marked as the replay would have, so its settle pass (which finds the entry its own first pass wrote, and
        // cannot tell) knows it too.
        if (replay === 'log')
            await audit(db, tenantId, request, VERB.replayed, null, {
                detail: { from: request.state, logged: requestId, found: 'log' },
            })
        const replayed = replay !== false
        const emails = await runAddresses(deps.auth, tenantSlug, userId, stored, replayed)
        if (emails.length !== stored.length || emails.some((email, i) => email !== stored[i])) {
            const narrowed = await update(request.state, { subjectEmails: emails })
            if (!narrowed) return { outcome: 'skipped', state: request.state }
            request = narrowed
        }
        const input = { userId, emails, pseudonym, unlinked }
        const subject: PersonalDataSubject = { tenantId, tenantSlug, requestId, ...input }
        const context: PersonalDataHookContext = {
            subject,
            db,
            storage: deps.storage,
            now,
            pass: settle ? 'settle' : 'first',
        }

        if (prechecked) {
            step = 'precheck'
            const verdict = inventory.precheck ? await inventory.precheck(context) : { ok: true as const }
            if (!verdict.ok) {
                const reason = CODE.test(verdict.reason) ? verdict.reason : 'precheck'
                const blocked = await update('blocked', { ...failure, lastError: reason })
                return blocked ? { outcome: 'blocked', reason } : { outcome: 'skipped', state: request.state }
            }
            const running = await update('running', { nextRunAt: lease })
            if (!running) return { outcome: 'skipped', state: request.state }
            request = running
        }

        step = 'step-2.exports'
        await dropExports(db, tenantId, userId, deps)

        step = 'step-3.auth'
        const orgSlugs = (await tenantOrgs(db, tenantId)).map((org) => org.slug)
        if (!replayed) {
            await deps.auth.removeFromOrgs(tenantSlug, userId, orgSlugs)
            for (const email of emails) await deps.auth.revokeInvites(email, orgSlugs)
        }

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
            if (!replayed) await deps.auth.deleteAccount(tenantSlug, userId, orgSlugs)
            // The log entry the replay acts on after a backup restore, written once the person's rows are erased and
            // before the request moves on: a restore in the 15 minutes before the settle pass must find it. Never earlier,
            // when an erasure may still be cancelled: an entry for one that never ran would have the replay erase someone
            // who was never erased. A write that fails leaves the request where it is, to be retried.
            step = 'log'
            if (deps.erasureLog) {
                await writeErasureLogEntry(deps.erasureLog, { tenantId, requestId, userId, emails, pseudonym, now })
            }
            step = 'finish'
            const settling = await update('settling', {
                lastError: null,
                nextRunAt: new Date(now.getTime() + PERSONAL_DATA_SETTLE_MS),
            })
            return settling ? { outcome: 'settling' } : { outcome: 'skipped', state: request.state }
        }

        // Again before `done`, which keeps the entry the first pass wrote (`writeErasureLogEntry` never replaces one): this
        // finishes a request whose first pass ran before the log existed, and checks the stored entry is this key's.
        step = 'log'
        if (deps.erasureLog) {
            await writeErasureLogEntry(deps.erasureLog, { tenantId, requestId, userId, emails, pseudonym, now })
        }

        step = 'finish'
        // Recorded before the move: a move that then fails runs the settle pass again and records it twice, which is
        // better than a done erasure with no event. Recorded as the request still names its subject (`auditActor`).
        await audit(db, tenantId, request, VERB.erased, null)
        const done = await update('done', { lastError: null, nextRunAt: null })
        return done ? { outcome: 'done' } : { outcome: 'skipped', state: request.state }
    } catch {
        try {
            // A held request is never due before its hold ends, so it is not listed every tick until then.
            const holdEndsLater =
                request.state === 'held' && heldUntil !== null && Date.parse(heldUntil) > failure.nextRunAt.getTime()
            await update(request.state, {
                ...failure,
                ...(holdEndsLater && heldUntil !== null && { nextRunAt: new Date(heldUntil) }),
                lastError: step,
            })
        } catch {
            // The claim already put the next run at the backoff: the request runs again then.
        }
        return { outcome: 'failed', state: request.state, code: step }
    }
}

/**
 * Records an event of the replay after a backup restore (./personal-data-replay.ts) on a request it opened or moved on:
 * `-requested` for one it opened, `-replayed` for one it found already there in a state before its erasure finished. The
 * actor is the request's starter, as for the tick's events (`auditActor`); the org that of its `-requested` event, else
 * the operator org or the tenant's first.
 */
export async function recordReplayEvent(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    event: 'requested' | 'replayed',
    detail: Record<string, string | number | boolean>,
): Promise<void> {
    await audit(db, tenantId, request, VERB[event], null, { detail })
}

export { type ErasureLogDeps, findErasedPseudonyms } from './erasure-log'

/**
 * Whether a run is the replay of a logged erasure (./personal-data-replay.ts): `marked`, a request the replay reopened
 * (`requested_by` the replay) or moved on (a `-replayed` event naming this very request); `log`, on a first pass, a
 * signed entry already stored for it (a request the restore held from before its run, reached by the drain before the
 * replay, or a first pass retried after its own entry was written, whose provider half had already run: step 6 comes
 * before the write), which the caller then marks. Not one the replay converged on, another open erasure of the person
 * (opened since the restore, or held by the backup): that one is theirs, provider half included.
 */
async function replaysLoggedErasure(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    log: ErasureLogDeps | null,
    settle: boolean,
): Promise<'marked' | 'log' | false> {
    if (request.requestedBy === ERASURE_REPLAY_ACTOR) return 'marked'
    const details = await auditDetails(db, tenantId, request.id, VERB.replayed)
    if (details.some((detail) => detail['logged'] === request.id)) return 'marked'
    // A first pass whose entry this key already wrote: a request the restore held from before its run, reached by the
    // drain before the replay could mark it (the entry is written at the end of the first pass, so a request's own first
    // pass never finds one). An entry this key did not write is no evidence: the run's `log` step refuses it.
    if (settle || !log) return false
    const entry = await readErasureLogEntry(log.storage, erasureLogObjectKey(tenantId, request.id))
    return entry !== null && entrySignedWith(await log.key(), entry) ? 'log' : false
}
