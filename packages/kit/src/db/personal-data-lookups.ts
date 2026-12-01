import type { DbPort } from '../ports/db'
import { OPEN_PERSONAL_DATA_REQUEST_STATES, type PersonalDataRequestState } from './personal-data'

/**
 * The reads the personal-data request service needs beside `./personal-data.ts` (safeinsights/sssb#101): which tenant a
 * request is in, the tenant's orgs, the person's export requests, and the org a request was opened from. Internal: the
 * service (`@sssb/kit/server-lib/personal-data`) is the only caller.
 */

/** The tenant's slug, by its id: the auth port names a tenant by slug. Null when there is no such tenant. */
export async function tenantSlugForId(db: DbPort, tenantId: string): Promise<string | null> {
    // The tenant-less `tenants` infra table, read as `tenantIdForSlug` (./tenant-lookup.ts) reads it.
    await db.ready()
    const row = await db.getDb().selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirst()
    return row?.slug ?? null
}

/**
 * The tenant's own orgs, read inside `withTenant` and filtered by the tenant as well, in slug order. Their slugs are
 * what the auth port's personal-data methods are confined to, so a revocation or a removal never leaves the tenant.
 */
export async function tenantOrgs(db: DbPort, tenantId: string): Promise<{ id: string; slug: string }[]> {
    return db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('organizations')
            .select(['id', 'slug'])
            .where('tenant_id', '=', tenantId)
            .orderBy('slug', 'asc')
            .execute(),
    )
}

/** The states an erasure drops an export from: every open one, and `done` (its copy is still stored). */
const DROPPABLE_EXPORT_STATES: readonly PersonalDataRequestState[] = [...OPEN_PERSONAL_DATA_REQUEST_STATES, 'done']

/** The person's export requests that an erasure must drop: the open ones and the done ones, with their copies' keys. */
export async function exportsToDrop(
    db: DbPort,
    tenantId: string,
    subjectUserId: string,
): Promise<{ id: string; state: PersonalDataRequestState; artifactKey: string | null }[]> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .select(['id', 'state', 'artifact_key'])
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'export')
            .where('subject_user_id', '=', subjectUserId)
            .where('state', 'in', DROPPABLE_EXPORT_STATES)
            .orderBy('created_at', 'asc')
            .execute(),
    )
    return rows.map((row) => ({
        id: row.id,
        state: row.state as PersonalDataRequestState,
        artifactKey: row.artifact_key,
    }))
}

/**
 * The org a request was opened from: the org of its first `<event>` audit row (the `-requested` one), found by the
 * request's id. Null when there is none (a request opened by something that records no such event).
 */
export async function auditedRequestOrg(
    db: DbPort,
    tenantId: string,
    requestId: string,
    action: string,
): Promise<string | null> {
    const row = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select('org_id')
            .where('tenant_id', '=', tenantId)
            .where('subject_type', '=', 'PersonalDataRequest')
            .where('subject_id', '=', requestId)
            .where('action', '=', action)
            .orderBy('at', 'asc')
            .orderBy('id', 'asc')
            .limit(1)
            .executeTakeFirst(),
    )
    return row?.org_id ?? null
}

/** The details of a request's `<event>` audit rows, oldest first (each a parsed object; one with none is `{}`). */
export async function auditDetails(
    db: DbPort,
    tenantId: string,
    requestId: string,
    action: string,
): Promise<Record<string, unknown>[]> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select('detail')
            .where('tenant_id', '=', tenantId)
            .where('subject_type', '=', 'PersonalDataRequest')
            .where('subject_id', '=', requestId)
            .where('action', '=', action)
            .orderBy('at', 'asc')
            .orderBy('id', 'asc')
            .execute(),
    )
    return rows.map((row) => {
        const detail: unknown = typeof row.detail === 'string' ? JSON.parse(row.detail) : row.detail
        return typeof detail === 'object' && detail !== null ? (detail as Record<string, unknown>) : {}
    })
}
