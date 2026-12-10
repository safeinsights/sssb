/**
 * The scope a team's audit list reads in (safeinsights/sssb#473): one tenant, and one org inside it, both resolved
 * from the reader's own session after the list's read was authorized.
 *
 * Internal on purpose: this module has no subpath in `@sssb/kit`'s `exports`, so an app cannot mint a scope, and
 * `listAuditEvents` (`@sssb/kit/db/audit-list`) can be handed one only by SSSB's own code, the list's authorization
 * (`@sssb/kit/server-lib/audit-list`) above all. The brand makes a plain `{ tenantId, orgId }`, such as one built from
 * a request's parameters, a compile error where a scope is expected.
 */

declare const AUDIT_LIST_SCOPE: unique symbol

/** One tenant and one org in it, as the list's authorization resolved them. Mint it with {@link auditListScope}. */
export interface AuditListScope {
    readonly tenantId: string
    /** The org's row id (a uuid), never its slug. */
    readonly orgId: string
    readonly [AUDIT_LIST_SCOPE]: true
}

/** Mints a scope. Only code that has just authorized the reader's read of the org's trail calls it. */
export function auditListScope(fields: { tenantId: string; orgId: string }): AuditListScope {
    return { tenantId: fields.tenantId, orgId: fields.orgId } as AuditListScope
}
