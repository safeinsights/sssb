import type { Transaction } from 'kysely'
import { PERSONAL_COPY_AUDIT_ACTIONS } from '../core/audit'
import type { KeysetPosition } from '../core/keyset'
import type { DbPort } from '../ports/db'
import { requireAuditListScope, type AuditListScope } from './audit-list-scope'
import { keysetPage, type KeysetPage } from './keyset'
import type { DB } from './schema'

/**
 * A team's audit trail as a list (safeinsights/sssb#473): one org's `audit_events`, newest first, a page at a time,
 * narrowed by filters a server resolved. The query half; who may read it, what a filter or a search resolves to, and
 * how a row is shown are `@sssb/kit/server-lib/audit-list`'s.
 *
 * - **Scope.** It reads in an {@link AuditListScope}, which only SSSB's own authorization mints (./audit-list-scope.ts
 *   has no published subpath), never an org taken from a request. The tenant is `withTenant`'s, so RLS holds every
 *   page to it; the org is a conjunct of the one query `keysetPage` re-runs on every page, so a cursor can only narrow
 *   it.
 * - **Order.** Newest first by `at`, the id breaking ties, fixed here and never chosen by a caller. The index is
 *   migration 0029's `audit_events_org_at_id_idx`.
 * - **Filters.** Lists of values, never text: verbs, actor ids, a window of instants, and a search already resolved to
 *   the verbs, actors and subjects it matched. Nothing here reads `detail` or matches a term against a column, so no
 *   search can find a row by what its `detail` holds. Each list holds at most {@link AUDIT_LIST_MAX_IDS} values; a
 *   longer one is a caller's bug, refused before any query.
 * - **What is never listed.** A person's own copy of their data (`PERSONAL_COPY_AUDIT_ACTIONS`): the rows stay in the
 *   table, as evidence, and a team's list leaves them out whatever its filters ask.
 * - **No cursor carries the filters.** A page re-applies the filter it is given. A caller keeps the filter it walked
 *   with, and starts again from the top when the filter changes.
 */

/** The most values one filter list, or one list of a search, may hold. */
export const AUDIT_LIST_MAX_IDS = 200

/** How many of the org's newest rows `listAuditActorIds` reads for its candidates. */
export const AUDIT_ACTOR_SCAN_ROWS = 5000

/** One audit subject a search resolved to: the row's `subject_type` and `subject_id`. */
export interface AuditSubjectRef {
    type: string
    id: string
}

/**
 * What a search resolved to before it reached the log: never the term. A row matches when ANY list holds its value
 * (its verb, its actor, or its subject). Every list left out or empty, the search matches nothing.
 */
export interface AuditEventSearch {
    verbs?: readonly string[]
    actorIds?: readonly string[]
    subjects?: readonly AuditSubjectRef[]
}

/**
 * The filters of one walk. Each one given narrows the list; an empty `verbs` or `actorIds` admits no row at all, so a
 * filter that resolved to nothing never reads as "no filter".
 */
export interface AuditEventFilter {
    verbs?: readonly string[]
    actorIds?: readonly string[]
    search?: AuditEventSearch
    /** An instant (ISO 8601): rows at or after it. */
    from?: string
    /** An instant (ISO 8601): rows strictly before it. */
    to?: string
}

/** One row of the list, camel-cased. `detail` is the row's own, unchecked: render it as text or not at all. */
export interface AuditEventRow {
    id: string
    /** The row's instant as Postgres renders it, in UTC with microseconds (`2026-12-10T09:30:00.123456Z`). */
    at: string
    orgId: string
    actorUserId: string
    action: string
    subjectType: string
    subjectId: string | null
    detail: unknown
}

const EMPTY: KeysetPage<AuditEventRow> = { rows: [], nextCursor: null }

/** A list, checked against the bound, or undefined when the caller gave none. */
function bounded<T>(name: string, list: readonly T[] | undefined): readonly T[] | undefined {
    if (list !== undefined && list.length > AUDIT_LIST_MAX_IDS)
        throw new Error(
            `SSSB: listAuditEvents: ${name} holds ${list.length} values, over the ${AUDIT_LIST_MAX_IDS} a list may hold (@sssb/kit/db/audit-list)`,
        )
    return list
}

/**
 * An ISO 8601 instant that names its zone: a date, a time to the minute (seconds and up to six fraction digits
 * optional), and `Z` or an offset. Without the zone Postgres would read the bound in the session's time zone, which no
 * adapter pins.
 */
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-](\d{2}):(\d{2}))$/

/** Whether `text` is an instant {@link INSTANT} describes on a real calendar day, in a year `timestamptz` holds. */
function isInstant(text: string): boolean {
    const match = INSTANT.exec(text)
    if (match === null) return false
    const [year, month, day, hour, minute, second = 0, offsetHour = 0, offsetMinute = 0] = match
        .slice(1)
        .map((part) => (part === undefined ? undefined : Number(part)))
    if (year! < 1 || hour! > 23 || minute! > 59 || second > 59 || offsetHour > 15 || offsetMinute > 59) return false
    // Round-trip the date, so a day the month does not have (`2021-02-30`) is refused rather than rolled over.
    const date = new Date(Date.UTC(2000, month! - 1, day!))
    date.setUTCFullYear(year!)
    return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}

/**
 * A bound, checked so that a malformed one is refused here, never failing as a cast error inside the query (which the
 * Data API reports with no SQLSTATE) or read in a zone it does not name.
 */
function instant(name: string, value: string | undefined): string | undefined {
    if (value !== undefined && !isInstant(value))
        throw new Error(
            `SSSB: listAuditEvents: ${name} is not an ISO 8601 instant with a zone (@sssb/kit/db/audit-list)`,
        )
    return value
}

/** The search's subjects, grouped by type: one `subject_type = … AND subject_id IN (…)` per type. */
function subjectsByType(subjects: readonly AuditSubjectRef[]): Array<[string, string[]]> {
    const byType = new Map<string, string[]>()
    for (const { type, id } of subjects) byType.set(type, [...(byType.get(type) ?? []), id])
    return [...byType]
}

/**
 * One page of the org's audit trail, newest first. `page.limit` is clamped by `keysetPage` (at most 100); `page.after`
 * is a position from `parseDbKeysetCursor`, never a raw cursor.
 */
export async function listAuditEvents(
    db: DbPort,
    scope: AuditListScope,
    filter: AuditEventFilter,
    page: { after: KeysetPosition | null; limit: number },
): Promise<KeysetPage<AuditEventRow>> {
    requireAuditListScope(scope)
    const verbs = bounded('verbs', filter.verbs)
    const actorIds = bounded('actorIds', filter.actorIds)
    const searchVerbs = bounded('search.verbs', filter.search?.verbs) ?? []
    const searchActors = bounded('search.actorIds', filter.search?.actorIds) ?? []
    const searchSubjects = subjectsByType(bounded('search.subjects', filter.search?.subjects) ?? [])
    const from = instant('from', filter.from)
    const to = instant('to', filter.to)
    // A filter that resolved to nothing admits nothing: no query is run for it.
    if (verbs?.length === 0 || actorIds?.length === 0) return EMPTY
    if (filter.search !== undefined && searchVerbs.length + searchActors.length + searchSubjects.length === 0)
        return EMPTY

    // Named and typed, so `keysetPage` infers the table before it checks `orderBy` (./keyset.ts, the inference note).
    const build = (trx: Transaction<DB>) => {
        let query = trx
            .selectFrom('audit_events')
            .select(['id', 'org_id', 'actor_user_id', 'action', 'subject_type', 'subject_id', 'detail'])
            .where('org_id', '=', scope.orgId)
            .where('action', 'not in', PERSONAL_COPY_AUDIT_ACTIONS)
        if (verbs !== undefined) query = query.where('action', 'in', verbs)
        if (actorIds !== undefined) query = query.where('actor_user_id', 'in', actorIds)
        if (from !== undefined) query = query.where('at', '>=', from)
        if (to !== undefined) query = query.where('at', '<', to)
        if (filter.search !== undefined)
            query = query.where((eb) =>
                eb.or([
                    ...(searchVerbs.length > 0 ? [eb('action', 'in', searchVerbs)] : []),
                    ...(searchActors.length > 0 ? [eb('actor_user_id', 'in', searchActors)] : []),
                    ...searchSubjects.map(([type, ids]) =>
                        eb.and([eb('subject_type', '=', type), eb('subject_id', 'in', ids)]),
                    ),
                ]),
            )
        return query
    }
    const result = await keysetPage(db, { tenantId: scope.tenantId, after: page.after, limit: page.limit }, build, 'at')
    return {
        rows: result.rows.map((row) => ({
            id: row.id,
            // The pager's own rendering of the ordering key: full precision, and the same text on every driver.
            at: row.keyset_at,
            orgId: row.org_id,
            actorUserId: row.actor_user_id,
            action: row.action,
            subjectType: row.subject_type,
            subjectId: row.subject_id,
            detail: row.detail,
        })),
        nextCursor: result.nextCursor,
    }
}

/**
 * The people who acted in the org, as the list may name them: its distinct actor ids, most recently active first, at
 * most `limit` of them (clamped to 1..{@link AUDIT_LIST_MAX_IDS}). Never an id with a `:` (an erased person's
 * pseudonym, a `system:` writer, a machine), and never someone whose only rows are their own copy of their data. These
 * are candidates only: the list offers one as a filter only once the reader's people source has named them.
 *
 * Read from the org's newest {@link AUDIT_ACTOR_SCAN_ROWS} rows, not its whole trail, so the cost does not grow with the
 * trail: someone whose last row is older than that is not a candidate.
 */
export async function listAuditActorIds(
    db: DbPort,
    scope: AuditListScope,
    limit: number = AUDIT_LIST_MAX_IDS,
): Promise<string[]> {
    const take = Number.isFinite(limit)
        ? Math.min(Math.max(Math.floor(limit), 1), AUDIT_LIST_MAX_IDS)
        : AUDIT_LIST_MAX_IDS
    requireAuditListScope(scope)
    const rows = await db.withTenant(scope.tenantId, (trx) =>
        trx
            // The newest rows only, read down the list's own index, so the cost stays bounded however long the org's
            // trail grows: a GROUP BY over the whole trail cannot stop early.
            .selectFrom((eb) =>
                eb
                    .selectFrom('audit_events')
                    .select(['actor_user_id', 'at'])
                    .where('org_id', '=', scope.orgId)
                    .where('action', 'not in', PERSONAL_COPY_AUDIT_ACTIONS)
                    .where('actor_user_id', 'not like', '%:%')
                    .orderBy('at', 'desc')
                    .orderBy('id', 'desc')
                    .limit(AUDIT_ACTOR_SCAN_ROWS)
                    .as('recent'),
            )
            .select('actor_user_id')
            .groupBy('actor_user_id')
            .orderBy((eb) => eb.fn.max('at'), 'desc')
            .orderBy('actor_user_id', 'asc')
            .limit(take)
            .execute(),
    )
    return rows.map((row) => row.actor_user_id)
}
