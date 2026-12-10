import * as auditSeam from '@sssb/app-config/audit'
import { abilityActorFromUser, authorize } from '../authz/authorize'
import { type AbilitySubject, BASE_SUBJECT_TYPES } from '../core/abilities'
import type { AuditListSubjectOf } from '../core/audit-list'
import { auditListScope, type AuditListScope } from '../db/audit-list-scope'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { NotFoundError } from '../ports/errors'

/**
 * Who may read a team's audit trail as a list (safeinsights/sssb#473), and the scope the list's query reads in.
 *
 * - **The subject.** SSSB's `AuditEvent` on the session's own org: its admins and staff may read it, operators through
 *   the staff org, and nobody else (`@sssb/kit/core/abilities`). Under a fixed org source every person is `none` or
 *   `restricted` and `AuditEvent` admits no one, so the app names a subject of its OWN on the audit seam
 *   (`auditListSubject`, `AuditListSubjectOf` in `@sssb/kit/core/audit-list`), which its `appAbilityRules` grant to
 *   its own admins. It is one export, read here, so the route, the page and everything the list asks of later all
 *   authorize the same subject; never an argument a caller could vary.
 * - **The scope.** Only {@link authorizeAuditList} mints the scope `@sssb/kit/db/audit-list` reads in, after it
 *   authorized, from the SESSION's tenant and org: never an org a request names.
 */

const BASE_SUBJECTS: ReadonlySet<string> = new Set(BASE_SUBJECT_TYPES)

/**
 * The subject a person's read of the list is authorized on: the audit seam's `auditListSubject(user)` when the app
 * exports one, else `AuditEvent` on the session's org. Throws when the app's names one of SSSB's subjects other than
 * `AuditEvent`: a subject anyone may read (`Notification` with the reader as owner, say) would open the trail to all.
 */
export function auditListSubjectFor(user: AuthUser): AbilitySubject {
    const named =
        'auditListSubject' in auditSeam ? (auditSeam as Record<string, unknown>)['auditListSubject'] : undefined
    if (named === undefined) return { type: 'AuditEvent', orgId: user.orgSlug }
    if (typeof named !== 'function')
        throw new Error("SSSB: the audit seam's auditListSubject is not a function of the session's user")
    // Typed for the app; judged here as whatever it returns, since a cast or plain JavaScript reaches this too.
    const subject: unknown = (named as AuditListSubjectOf)(user)
    const type = typeof subject === 'object' && subject !== null ? (subject as { type?: unknown }).type : undefined
    if (typeof type !== 'string')
        throw new Error("SSSB: the audit seam's auditListSubject returned no subject (an object with a type)")
    const proto: unknown = Object.getPrototypeOf(subject)
    if (proto !== Object.prototype && proto !== null)
        throw new Error(
            "SSSB: the audit seam's auditListSubject returned a class instance: return a plain object, whose fields are its own",
        )
    if (BASE_SUBJECTS.has(type) && type !== 'AuditEvent')
        throw new Error(
            `SSSB: the audit seam's auditListSubject names ${type}, one of SSSB's own subjects: name one of the app's, which its appAbilityRules grant to its admins`,
        )
    // A copy with the type just judged, so a getter cannot answer one type here and another to `authorize`.
    return { ...(subject as AbilitySubject), type } as AbilitySubject
}

/**
 * Authorizes the person's read of their org's audit trail and returns the scope the list reads in: their own tenant and
 * org, resolved from the session, with the person as its actor. A refusal is `authorize`'s `ForbiddenError`; an org
 * with no row is a `NotFoundError`, after the refusal, so nobody learns whether an org exists that they may not read.
 *
 * A route's own handler still calls `authorize(user, user.orgSlug, 'read', auditListSubjectFor(user))` on its path, as
 * the authorization scan asks of every handler; this checks again, so the scope can never be had without it.
 */
export async function authorizeAuditList(deps: { db: DbPort }, user: AuthUser): Promise<AuditListScope> {
    authorize(user, user.orgSlug, 'read', auditListSubjectFor(user))
    const tenantId = await tenantIdForSlug(deps.db, user.tenantSlug)
    const orgId = tenantId === null ? null : await orgIdForSlug(deps.db, tenantId, user.orgSlug)
    if (tenantId === null || orgId === null) throw new NotFoundError()
    return auditListScope({
        tenantId,
        orgId,
        orgSlug: user.orgSlug,
        // Anchored to the org's row id, as `sessionCaller` anchors one: what the list later asks of the reader is asked
        // about rows, whose `orgId` is that id, never the slug.
        actor: abilityActorFromUser(user, orgId),
    })
}
