/**
 * The scope a team's audit list reads in (safeinsights/sssb#473): one tenant, and one org inside it, both resolved
 * from the reader's own session after the list's read was authorized.
 *
 * Internal on purpose: this module has no subpath in `@sssb/kit`'s `exports`, and `sssb/no-path-into-kit` refuses an
 * app's path into the package, so an app cannot import the minter, and the list's query (./audit-list.ts) is handed a
 * scope only by SSSB's own code, the list's authorization above all.
 * Two guards, one for each way round them:
 *
 * - the brand makes a plain object of the same fields, such as one built from a request's parameters, a compile error
 *   where a scope is expected;
 * - a cast gets past the brand, so the query also checks, at run time, that the object it was handed is one this module
 *   minted ({@link requireAuditListScope}), and refuses any other.
 */

import type { AbilityActor } from '../core/abilities'

declare const AUDIT_LIST_SCOPE: unique symbol

/** One tenant and one org in it, as the list's authorization resolved them. Mint it with {@link auditListScope}. */
export interface AuditListScope {
    readonly tenantId: string
    /** The org's row id (a uuid), never its slug. */
    readonly orgId: string
    /** The same org's slug, as the session and the auth port name it. */
    readonly orgSlug: string
    /** Who reads: the session's person, whose read of the list was authorized, for what the list asks of them later. */
    readonly actor: AbilityActor
    readonly [AUDIT_LIST_SCOPE]: true
}

/** Every scope this module minted, and nothing else: a forged or copied object is not in it. */
const minted = new WeakSet<object>()

/** Mints a scope. Only code that has just authorized the reader's read of the org's trail calls it. */
export function auditListScope(fields: {
    tenantId: string
    orgId: string
    orgSlug: string
    actor: AbilityActor
}): AuditListScope {
    const scope = Object.freeze({
        tenantId: fields.tenantId,
        orgId: fields.orgId,
        orgSlug: fields.orgSlug,
        actor: Object.freeze({ ...fields.actor }),
    }) as AuditListScope
    minted.add(scope)
    return scope
}

/** Throws unless `scope` is one {@link auditListScope} minted: a cast to the type does not make one. */
export function requireAuditListScope(scope: AuditListScope): void {
    if (!minted.has(scope))
        throw new Error(
            'SSSB: the audit list was handed a scope its authorization did not mint (@sssb/kit, src/db/audit-list.ts)',
        )
}
