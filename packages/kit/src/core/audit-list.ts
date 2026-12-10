import type { AppSubjectType } from '@sssb/app-config/abilities'
import * as auditSeam from '@sssb/app-config/audit'
import type { AuthUser } from '../ports/auth'
import type { AbilitySubject } from './abilities'
import {
    type AuditActors,
    type AuditActorView,
    type AuditTranslator,
    auditActorLabel,
    auditWhich,
    clipAuditText,
    type FrameworkAuditAction,
    isAuditVerb,
    PERSONAL_COPY_AUDIT_ACTIONS,
    resolveAuditActor,
} from './audit'
import { sameOriginPath } from './same-origin-path'
import { isFilterDay } from './time-zone'

/**
 * A team's audit trail as a list (safeinsights/sssb#473): the pure half, shared by the server that reads the list, the
 * screen that shows it and the static demo's twin, so all three agree on what a filter means and on what reaches a
 * browser.
 *
 * - **Groups.** SSSB groups its own verbs ({@link FRAMEWORK_AUDIT_GROUPS}); an app groups its own, and may claim one of
 *   SSSB's, on the audit seam's optional `auditVerbGroups`. A filter names a group, never a list of verbs.
 * - **The query** a page holds in its URL ({@link AuditListQuery}): a group, an actor, a range of days and a search
 *   term, parsed and written by the two functions here, so no screen or route parses it its own way.
 * - **The wire.** What a row becomes on its way to a browser ({@link AuditListItem}): its label's parts, never an
 *   actor's id, and never an erased person's pseudonym.
 * - **Hooks' input and output.** Which rows an app's detail hook may see ({@link auditHookRows}), and what of its answer
 *   is kept ({@link auditRowExtra}).
 * - **The subject the list is read on**, under a fixed org source, is the app's (`auditListSubject` on the seam,
 *   {@link AuditListSubjectOf}); `@sssb/kit/server-lib/audit-list` reads it and refuses one of SSSB's.
 */

/** The prefix of both tokens erasing a person leaves (`erased:<uuid>`, the pseudonym, and the unlinked one). */
const ERASURE_TOKEN = 'erased:'

/**
 * SSSB's own verbs, grouped for the list's filter. Every framework verb is in exactly one group, but a person's own
 * copy of their data (`PERSONAL_COPY_AUDIT_ACTIONS`), which the list never shows; the kit's test holds that.
 */
export const FRAMEWORK_AUDIT_GROUPS = {
    team: ['membership.invited', 'agreement.accepted', 'org.binding-refused', 'org.time-zone-set'],
    jobs: ['job.submitted', 'schedule.fired', 'schedule.disabled'],
    integrations: [
        'webhook-endpoint.created',
        'webhook-endpoint.enabled',
        'webhook-endpoint.disabled',
        'webhook-endpoint.deleted',
        'webhook.delivered',
        'webhook.dead',
        'inbound-email.received',
    ],
    'personal-data': [
        'personal-data.erasure-requested',
        'personal-data.erasure-held',
        'personal-data.erasure-paused',
        'personal-data.erasure-resumed',
        'personal-data.erased',
        'personal-data.erasure-cancelled',
        'personal-data.erasure-replayed',
    ],
} as const satisfies Readonly<Record<string, readonly FrameworkAuditAction[]>>

/**
 * The shape of the audit seam's optional `auditVerbGroups`: each group's id (lower-case letters, digits and hyphens,
 * none of SSSB's) and its verbs, each verb in one group at most. Label each group in the app's catalog under
 * `auditGroups.<id>`, in every locale, as plain text.
 *
 *     export const auditVerbGroups = { tickets: ['ticket.created', 'ticket.assigned'] } satisfies AuditVerbGroups<AppAuditAction>
 */
export type AuditVerbGroups<Verb extends string = string> = { readonly [group: string]: readonly Verb[] }

/** One group the list's filter offers: SSSB's, labelled `auditList.groups.<id>`, or the app's, `auditGroups.<id>`. */
export interface AuditGroup {
    id: string
    owner: 'framework' | 'app'
    verbs: readonly string[]
}

const GROUP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
const FRAMEWORK_GROUP_IDS: ReadonlySet<string> = new Set(Object.keys(FRAMEWORK_AUDIT_GROUPS))
const PERSONAL_COPY: ReadonlySet<string> = new Set(PERSONAL_COPY_AUDIT_ACTIONS)

/** What is wrong with an app's `auditVerbGroups`, one line per problem; empty when it is well formed or absent. */
export function auditVerbGroupProblems(groups: unknown): string[] {
    if (groups === undefined) return []
    if (typeof groups !== 'object' || groups === null || Array.isArray(groups))
        return ['auditVerbGroups is not an object of group ids to lists of verbs']
    const problems: string[] = []
    const seen = new Map<string, string>()
    for (const [id, verbs] of Object.entries(groups)) {
        if (!GROUP_ID.test(id))
            problems.push(`group "${id}" is not an id (lower-case letters, digits and hyphens, at most 63)`)
        else if (FRAMEWORK_GROUP_IDS.has(id)) problems.push(`group "${id}" is one of SSSB's own groups`)
        if (!Array.isArray(verbs) || verbs.length === 0) {
            problems.push(`group "${id}" lists no verbs`)
            continue
        }
        for (const verb of verbs as unknown[]) {
            if (typeof verb !== 'string' || !isAuditVerb(verb))
                problems.push(`group "${id}" lists ${JSON.stringify(verb)}, which is not an audit verb`)
            else if (PERSONAL_COPY.has(verb))
                problems.push(`group "${id}" lists ${verb}, which the list never shows (a person's own copy)`)
            else if (seen.has(verb)) problems.push(`${verb} is in both group "${seen.get(verb)}" and group "${id}"`)
            else seen.set(verb, id)
        }
    }
    return problems
}

/** The audit seam's `auditVerbGroups`, looked up rather than imported by name since an app need not export it. */
export function seamAuditVerbGroups(): unknown {
    return 'auditVerbGroups' in auditSeam ? (auditSeam as Record<string, unknown>)['auditVerbGroups'] : undefined
}

/**
 * The list's groups: the app's, in the order it declares them, then SSSB's, less any verb the app claimed (a group
 * left with none is dropped). Throws, naming the problems, when the app's are malformed; the conformance suite's
 * `audit-seam` check fails the app first.
 */
export function auditGroupsOf(appGroups: unknown): AuditGroup[] {
    const problems = auditVerbGroupProblems(appGroups)
    if (problems.length > 0)
        throw new Error(`SSSB: the audit seam's auditVerbGroups is malformed: ${problems.join('; ')}`)
    const app = Object.entries((appGroups ?? {}) as AuditVerbGroups).map(([id, verbs]): AuditGroup => ({
        id,
        owner: 'app',
        verbs: [...verbs],
    }))
    const claimed = new Set(app.flatMap((group) => group.verbs))
    const framework = Object.entries(FRAMEWORK_AUDIT_GROUPS)
        .map(([id, verbs]): AuditGroup => ({ id, owner: 'framework', verbs: verbs.filter((v) => !claimed.has(v)) }))
        .filter((group) => group.verbs.length > 0)
    return [...app, ...framework]
}

/** Where a group's label lives in the merged catalog. */
export function auditGroupLabelKey(group: Pick<AuditGroup, 'id' | 'owner'>): string {
    return group.owner === 'framework' ? `auditList.groups.${group.id}` : `auditGroups.${group.id}`
}

/**
 * The filters a page holds in its URL. Every field is optional; a day is `YYYY-MM-DD` in the zone the screen shows
 * times in (turned into instants on the server with `zonedDayStart` / `zonedDayEnd`), and `to` is inclusive.
 */
export interface AuditListQuery {
    group?: string
    actor?: string
    from?: string
    to?: string
    q?: string
}

/** The shortest and longest search term, in code points, once trimmed. */
const AUDIT_SEARCH_MIN = 2
const AUDIT_SEARCH_MAX = 100
const ACTOR_MAX = 256

/** A parsed query, or the field that made it invalid (answer 400). */
export type AuditListQueryParse =
    { kind: 'query'; query: AuditListQuery } | { kind: 'invalid'; field: keyof AuditListQuery }

type ParamSource = URLSearchParams | Readonly<Record<string, string | readonly string[] | undefined>>

const QUERY_FIELDS = ['group', 'actor', 'from', 'to', 'q'] as const

/** Every value `params` holds for `name`. */
function valuesOf(params: ParamSource, name: string): string[] {
    if (params instanceof URLSearchParams) return params.getAll(name)
    const value = params[name]
    return value === undefined ? [] : typeof value === 'string' ? [value] : [...value]
}

const CONTROL = /\p{Cc}/u

/**
 * The list's query from a page's `searchParams` or a route's `URLSearchParams`, total: an empty value is an absent
 * one, other parameters are ignored, and anything else malformed (a field given twice, a group that is not a group's
 * shape, an actor holding a `:`, a day that is no calendar day in 1970..9998, `from` after `to`, a search term too
 * short or too long) is `invalid`. Whether a group or an actor is one the reader is OFFERED is the server's to check:
 * this reads shapes only.
 */
export function parseAuditListQuery(params: ParamSource): AuditListQueryParse {
    const query: AuditListQuery = {}
    for (const field of QUERY_FIELDS) {
        const values = valuesOf(params, field)
        if (values.length > 1) return { kind: 'invalid', field }
        const raw = values[0]
        const value = field === 'q' ? raw?.trim() : raw
        if (value === undefined || value === '') continue
        if (CONTROL.test(value)) return { kind: 'invalid', field }
        const valid =
            field === 'group'
                ? GROUP_ID.test(value)
                : field === 'actor'
                  ? value.length <= ACTOR_MAX && !value.includes(':')
                  : field === 'q'
                    ? Array.from(value).length >= AUDIT_SEARCH_MIN && Array.from(value).length <= AUDIT_SEARCH_MAX
                    : isFilterDay(value)
        if (!valid) return { kind: 'invalid', field }
        query[field] = value
    }
    if (query.from !== undefined && query.to !== undefined && query.from > query.to)
        return { kind: 'invalid', field: 'to' }
    return { kind: 'query', query }
}

/** The query as a URL's search string, without the `?`: its fields in a fixed order, absent ones left out. */
export function auditListQueryString(query: AuditListQuery): string {
    const params = new URLSearchParams()
    for (const field of QUERY_FIELDS) {
        const value = query[field]
        if (value !== undefined && value !== '') params.set(field, value)
    }
    return params.toString()
}

/**
 * The search a server resolved a term to, and the filters of one walk: lists of values, never text. A row matches the
 * search when ANY of its lists holds the row's value; an empty `verbs` or `actorIds` filter, or a search with nothing
 * in it, admits no row. The same meaning in SQL (`@sssb/kit/db/audit-list`) and in memory
 * ({@link filterAuditRowsInMemory}).
 */
export interface AuditSubjectRef {
    type: string
    id: string
}
export interface AuditRowSearch {
    verbs?: readonly string[]
    actorIds?: readonly string[]
    subjects?: readonly AuditSubjectRef[]
}
export interface AuditRowFilter {
    verbs?: readonly string[]
    actorIds?: readonly string[]
    search?: AuditRowSearch
    /** An instant (ISO 8601, naming its zone): rows at or after it. */
    from?: string
    /** An instant (ISO 8601, naming its zone): rows strictly before it. */
    to?: string
}

/** A row as the list reads it: the columns of `audit_events` a filter or a line needs. */
export interface AuditListRow {
    id: string
    /** The row's instant, ISO 8601. */
    at: string
    orgId: string
    actorUserId: string
    action: string
    subjectType: string
    subjectId: string | null
    detail?: unknown
}

/**
 * {@link AuditRowFilter} over rows in memory, as the static demo's twin holds them: the org's rows only, never a
 * person's own copy, newest first with the id breaking ties, as the server's query returns them. Page the result with
 * `keysetPageInMemory` (`@sssb/kit/core/keyset`).
 */
export function filterAuditRowsInMemory<Row extends AuditListRow>(
    rows: readonly Row[],
    scope: { orgId: string },
    filter: AuditRowFilter,
): Row[] {
    const { verbs, actorIds, search, from, to } = filter
    const fromAt = from === undefined ? undefined : Date.parse(from)
    const toAt = to === undefined ? undefined : Date.parse(to)
    const searched = (row: Row) =>
        search === undefined ||
        (search.verbs ?? []).includes(row.action) ||
        (search.actorIds ?? []).includes(row.actorUserId) ||
        (search.subjects ?? []).some((s) => s.type === row.subjectType && s.id === row.subjectId)
    return rows
        .filter(
            (row) =>
                row.orgId === scope.orgId &&
                !PERSONAL_COPY.has(row.action) &&
                (verbs === undefined || verbs.includes(row.action)) &&
                (actorIds === undefined || actorIds.includes(row.actorUserId)) &&
                (fromAt === undefined || Date.parse(row.at) >= fromAt) &&
                (toAt === undefined || Date.parse(row.at) < toAt) &&
                searched(row),
        )
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

/**
 * Who acted, as it reaches a browser: never an id. A person is their name as the reader's people source gives it, or
 * nobody named; an erased person is that alone, the pseudonym left on the server; a machine is "a service
 * credential", its id left there too. The reader is offered ids only as the actor filter's options.
 */
export type AuditActorWire =
    | { kind: 'person'; label: string | null }
    | { kind: 'erased' }
    | { kind: 'system'; name: string }
    | { kind: 'machine' }

/** An actor as {@link resolveAuditActor} resolved it, made fit for a browser. */
export function auditActorWire(actor: AuditActorView): AuditActorWire {
    switch (actor.kind) {
        case 'person':
            return { kind: 'person', label: actor.label }
        case 'erased':
            return { kind: 'erased' }
        case 'system':
            return { kind: 'system', name: actor.name }
        case 'machine':
            return { kind: 'machine' }
    }
}

/** Who acted, in words: `auditActorLabel`'s, but a machine, whose id the wire does not carry, is `auditList.actor.machine`. */
export function auditWireActorLabel(translator: AuditTranslator, actor: AuditActorWire): string {
    switch (actor.kind) {
        case 'person':
            return auditActorLabel(translator, { kind: 'person', id: '', label: actor.label })
        case 'erased':
            return auditActorLabel(translator, { kind: 'erased', pseudonym: '' })
        case 'system':
            return auditActorLabel(translator, actor)
        case 'machine':
            // A key no row writes: a constant, never built from a row.
            return (translator as unknown as (key: string) => string)('auditList.actor.machine')
    }
}

/** What an app's detail hook adds to a row: a line of text, and a link to the subject while it exists. */
export interface AuditRowExtra {
    detail?: string
    href?: string
}

/** One row as the screen shows it, built on the server. */
export interface AuditListItem {
    id: string
    at: string
    action: string
    /** For SSSB's verbs, which thing it acted on (`auditWhich`); null for an app's, whose detail its hook gives. */
    which: string | null
    actor: AuditActorWire
    detail?: string
    href?: string
}

/** Whether `value`, or any string inside it, holds an erasure token. */
function holdsErasureToken(value: unknown, depth = 0): boolean {
    if (typeof value === 'string') return value.includes(ERASURE_TOKEN)
    if (typeof value !== 'object' || value === null || depth > 8) return false
    return Object.values(value).some((child) => holdsErasureToken(child, depth + 1))
}

/**
 * The rows an app's detail hook may see: never one whose subject, or any string of whose detail, an erasure replaced
 * with a token, so no hook can look a token up and no detail is shown for what an erased person was. The actor is
 * never passed to a hook at all (the caller hands over these fields only).
 */
export function auditHookRows<Row extends Pick<AuditListRow, 'subjectId' | 'detail'>>(rows: readonly Row[]): Row[] {
    return rows.filter((row) => !holdsErasureToken(row.subjectId) && !holdsErasureToken(row.detail))
}

/**
 * What is kept of a hook's answer for one row: a `detail` that is a string, cut to 120 code points; an `href` that is a
 * path on this origin (`sameOriginPath`), so never a script or another site. Either is dropped when it holds an
 * erasure token, which would tie the rows of an erased person together.
 */
export function auditRowExtra(answer: unknown): AuditRowExtra {
    if (typeof answer !== 'object' || answer === null) return {}
    const { detail, href } = answer as { detail?: unknown; href?: unknown }
    const extra: AuditRowExtra = {}
    if (typeof detail === 'string' && detail.trim() !== '' && !holdsErasureToken(detail))
        extra.detail = clipAuditText(detail)
    const path = sameOriginPath(href)
    if (path !== null && !holdsErasureToken(path)) extra.href = path
    return extra
}

/**
 * The rows of one page as the screen shows them. `actors` are the names the reader's people source gave for the
 * rows' org (`auditActorsOf`); `extras` are the hooks' answers, already passed through {@link auditRowExtra}.
 */
export function toAuditListItems(
    rows: readonly AuditListRow[],
    actors: AuditActors | null,
    extras: ReadonlyMap<string, AuditRowExtra> = new Map(),
): AuditListItem[] {
    return rows.map((row) => ({
        id: row.id,
        at: row.at,
        action: row.action,
        which: auditWhich(row),
        actor: auditActorWire(resolveAuditActor(row, actors)),
        ...extras.get(row.id),
    }))
}

/**
 * The shape of the audit seam's optional `auditListSubject`: the subject a person's read of the list is authorized on,
 * for an app under a fixed org source, where SSSB's `AuditEvent` admits no one. Return one of the app's own subjects,
 * which its `appAbilityRules` grant to its own admins from its own data, never one of SSSB's.
 *
 *     export const auditListSubject: AuditListSubjectOf = (user) => ({ type: 'Desk', orgId: user.orgSlug })
 */
export type AuditListSubjectOf = (user: AuthUser) => AbilitySubject & { type: AppSubjectType | 'AuditEvent' }
