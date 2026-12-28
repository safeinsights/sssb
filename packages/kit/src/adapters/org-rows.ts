import { cache } from 'react'
import { recordAuditEvent } from '../db/audit'
import { orgBindingsForSlugs, orgNameForSlugs } from '../db/org-lookup'
import { keepSessionOrg, orgWrites } from '../db/session-org'
import type { DbPort } from '../ports/db'
import type { OrgBinding, OrgRows } from './configured-auth'
import { worldEpoch } from './world-epoch'

/**
 * The binding reads of the request being rendered, by what they asked. Every signed-in page reads the person several
 * times (the root layout, a protected layout, the page), and each read checks the active org's binding: React's
 * `cache` gives each server render its own map, so they share one query. Outside a render (a route handler, a job)
 * every call gets a new map, so nothing is shared and nothing outlives a request. A failed read is forgotten. A row
 * is shared only within one simulated world (./world-epoch.ts): a reset during a render takes its ids with it.
 */
const renderBindings = cache((): Map<string, Promise<OrgBinding[]>> => new Map())

/**
 * The org rows as the configured auth port reads them (./configured-auth.ts `OrgRows`), from a database: an org's
 * display name, its binding to the identity provider's organization (safeinsights/sssb#438), and a refused binding
 * recorded in the audit trail of the row's tenant (`org.binding-refused`, subject the `Org`). Both adapters' ports are
 * built over it, the fake's over the simulated world's database.
 *
 * The row a session was accepted in is kept for `sessionOrgOf` (../db/session-scope.ts, safeinsights/sssb#1232), with the
 * count of the kit's org writes from before its read began, so a write during the read drops it too.
 */
export function orgRowsOf(db: DbPort): OrgRows {
    /** The write count each row's read began at. */
    const readAt = new WeakMap<OrgBinding, number>()
    return {
        name: (tenantSlug, orgSlug) => orgNameForSlugs(db, tenantSlug, orgSlug),
        bindings(orgSlugs, tenantSlug) {
            const reads = renderBindings()
            const key = JSON.stringify([worldEpoch(), tenantSlug ?? null, [...orgSlugs].sort()])
            const pending = reads.get(key)
            if (pending) return pending
            const asOf = orgWrites()
            const loaded = orgBindingsForSlugs(db, orgSlugs, tenantSlug).then((found) => {
                for (const row of found) readAt.set(row, asOf)
                return found
            })
            reads.set(key, loaded)
            loaded.catch(() => {
                if (reads.get(key) === loaded) reads.delete(key)
            })
            return loaded
        },
        accepted(user, row) {
            const asOf = readAt.get(row)
            if (asOf === undefined || row.tenantSlug === undefined) return
            const { id, slug, tenantId, tenantSlug } = row
            keepSessionOrg(user, { id, slug, tenantId, tenantSlug, db, asOf })
        },
        async refused(refusal) {
            await recordAuditEvent(db, {
                tenantId: refusal.tenantId,
                orgId: refusal.orgId,
                actorUserId: refusal.userId,
                action: 'org.binding-refused',
                subjectType: 'Org',
                subjectId: refusal.orgId,
                detail: { reason: refusal.reason, providerOrgId: refusal.providerOrgId },
            })
        },
    }
}
