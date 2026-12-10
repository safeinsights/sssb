import type { AuditSubjectRef } from '@sssb/kit/core/audit-list'
import type { AuditDetailResolvers, AuditSubjectSearch } from '@sssb/kit/server-lib/audit-list'
import type { AppAuditAction } from '../app-config/audit'

/**
 * The fixture's audit-list hooks (safeinsights/sssb#473), as an app's audit route passes them to `loadAuditPage`: a
 * flagged docket's label and a link to it while it exists, and a search over dockets' labels. Each keeps to the
 * reader's team (`context.scope.orgId`) and to what the reader may read (`context.can`), which
 * `expectAuditHooksScoped` proves.
 */

/** A row id's shape: an id of another shape names no row, and would be a cast error inside the query. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A `like` pattern that matches `term` as written: its own `%`, `_` and `\` are no wildcards. */
function containing(term: string): string {
    return `%${term.replace(/[\\%_]/g, (character) => `\\${character}`)}%`
}

export const docketAuditDetails: AuditDetailResolvers<AppAuditAction> = {
    'docket.flagged': async (rows, context) => {
        const ids = rows.flatMap((row) =>
            row.subjectType === 'Docket' && row.subjectId && UUID.test(row.subjectId) ? [row.subjectId] : [],
        )
        if (ids.length === 0) return new Map()
        const dockets = await context.withTenant((trx) =>
            trx
                .selectFrom('dockets')
                .select(['id', 'org_id', 'label'])
                .where('id', 'in', ids)
                .where('org_id', '=', context.scope.orgId)
                .execute(),
        )
        const readable = new Map(
            dockets
                .filter((docket) => context.can('read', { type: 'Docket', orgId: docket.org_id }))
                .map((docket) => [docket.id, docket]),
        )
        return new Map(
            rows.flatMap((row) => {
                const docket = row.subjectId === null ? undefined : readable.get(row.subjectId)
                return docket === undefined ? [] : [[row.id, { detail: docket.label, href: `/dockets/${docket.id}` }]]
            }),
        )
    },
}

export const docketSubjectSearch: AuditSubjectSearch = async (term, context) => {
    const dockets = await context.withTenant((trx) =>
        trx
            .selectFrom('dockets')
            .select(['id', 'org_id'])
            .where('org_id', '=', context.scope.orgId)
            .where('label', 'ilike', containing(term))
            // The newest first, so every page of a search walk searches the same dockets.
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .limit(200)
            .execute(),
    )
    return dockets
        .filter((docket) => context.can('read', { type: 'Docket', orgId: docket.org_id }))
        .map((docket): AuditSubjectRef => ({ type: 'Docket', id: docket.id }))
}
