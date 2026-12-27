import { db } from '@sssb/kit/adapters/index'
import { sessionOrgOf } from '@sssb/kit/db/session-scope'
import type { AuthUser } from '@sssb/kit/ports/auth'

/**
 * The session's active tenant + org uuids — the resolution every product route used to repeat inline
 * before it could audit or query, kept in ONE place so its 404 (`unknown org`, for a
 * missing tenant too) cannot drift between routes. Callers return the Response verbatim when resolution
 * fails:
 *
 *     const resolved = await resolveOrgContext(user)
 *     if (resolved instanceof Response) return resolved
 *     const { tenantId, orgId } = resolved
 */
export async function resolveOrgContext(user: AuthUser): Promise<{ tenantId: string; orgId: string } | Response> {
    const org = await sessionOrgOf(db, user)
    if (!org) return Response.json({ error: 'unknown org' }, { status: 404 })
    return { tenantId: org.tenantId, orgId: org.id }
}
