import type { AuditRowExtra, AuditSubjectRef } from '@sssb/kit/core/audit-list'
import type { AuditDetailResolver, AuditDetailResolvers, AuditSubjectSearch } from '@sssb/kit/server-lib/audit-list'
import type { AppAuditAction } from '@/app-config/audit'

/**
 * The desk's hooks for the audit list (safeinsights/sssb#473), passed by `src/app/api/audit/route.ts` to
 * `loadAuditPage`. A ticket's row shows the ticket's reference and links to the queue while the ticket exists; an
 * assignment also names whom it was handed to, from the row's own `detail.assignee`, so each row says who was
 * assigned THEN. Every lookup keeps to the reader's team (`context.scope.orgId`) and to what the reader may read
 * (`context.can`); a person is named only through `context.personLabels`. `audit-hooks.test.ts` proves it with
 * `expectAuditHooksScoped`.
 */

/** A row id's shape: an id of another shape names no ticket, and would be a cast error inside the query. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A `like` pattern that matches `term` as written: its own `%`, `_` and `\` are no wildcards. */
function containing(term: string): string {
    return `%${term.replace(/[\\%_]/g, (character) => `\\${character}`)}%`
}

/** The assignee a `ticket.assigned` row recorded, or null. */
function assigneeOf(detail: unknown): string | null {
    if (typeof detail !== 'object' || detail === null) return null
    const assignee = (detail as { assignee?: unknown }).assignee
    return typeof assignee === 'string' && assignee !== '' ? assignee : null
}

const ticketDetail: AuditDetailResolver = async (rows, context) => {
    const ids = [
        ...new Set(
            rows.flatMap((row) =>
                row.subjectType === 'Ticket' && row.subjectId && UUID.test(row.subjectId) ? [row.subjectId] : [],
            ),
        ),
    ]
    if (ids.length === 0) return new Map()
    const tickets = await context.withTenant((trx) =>
        trx
            .selectFrom('tickets')
            .select(['id', 'org_id', 'ref'])
            .where('id', 'in', ids)
            .where('org_id', '=', context.scope.orgId)
            .execute(),
    )
    const readable = new Map(
        tickets
            .filter((ticket) => context.can('read', { type: 'Ticket', orgId: ticket.org_id }))
            .map((ticket) => [ticket.id, ticket.ref]),
    )
    const names = await context.personLabels(rows.flatMap((row) => assigneeOf(row.detail) ?? []))
    const answers = new Map<string, AuditRowExtra>()
    for (const row of rows) {
        const ref = row.subjectId === null ? undefined : readable.get(row.subjectId)
        if (ref === undefined) continue
        const assignee = assigneeOf(row.detail)
        const name = assignee === null ? undefined : names.get(assignee)
        answers.set(row.id, {
            detail: name === undefined ? ref : `${ref} · ${name}`,
            href: `/${context.locale}/dashboard`,
        })
    }
    return answers
}

export const deskAuditDetails: AuditDetailResolvers<AppAuditAction> = {
    'ticket.created': ticketDetail,
    'ticket.updated': ticketDetail,
    'ticket.assigned': ticketDetail,
}

/** Tickets of the reader's team whose subject or reference holds the term. */
export const deskSubjectSearch: AuditSubjectSearch = async (term, context) => {
    const pattern = containing(term)
    const tickets = await context.withTenant((trx) =>
        trx
            .selectFrom('tickets')
            .select(['id', 'org_id'])
            .where('org_id', '=', context.scope.orgId)
            .where((eb) => eb.or([eb('subject', 'ilike', pattern), eb('ref', 'ilike', pattern)]))
            // The newest first, so every page of a search walk searches the same tickets.
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .limit(200)
            .execute(),
    )
    return tickets
        .filter((ticket) => context.can('read', { type: 'Ticket', orgId: ticket.org_id }))
        .map((ticket): AuditSubjectRef => ({ type: 'Ticket', id: ticket.id }))
}
