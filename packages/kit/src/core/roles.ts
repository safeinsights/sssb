/**
 * `none` is the lowest: a signed-in person with no standing in the org they are placed in. A fixed org source
 * (`AUTH_ORG_SOURCE=fixed`, the app's `params.auth`) gives it to every user of the deployment's identity provider by
 * default (its other choice is `restricted`). It grants nothing a membership would: no org-scoped access in the
 * framework's rules or the app's, and never manage-all (`hasStanding`). It is not grantable by invite.
 */
export const ROLES = ['admin', 'staff', 'member', 'guest', 'restricted', 'none'] as const
export type Role = (typeof ROLES)[number]

/**
 * Whether a role carries standing in the org its holder is placed in: every role but `none`. The ability layer
 * treats a holder without standing as outside every org (`sameOrg` is false, framework rules and app rules alike) and
 * never lets it wield the staff org's manage-all.
 */
export function hasStanding(role: Role): boolean {
    return role !== 'none'
}

// The designated staff/operator org slug (or null, for an app with no operators) is an app/deployment choice, so it
// lives on the seam as `staffOrgSlug` (src/app-config/abilities.ts, read through ./operator-org.ts) — NOT here. DISAMBIGUATION: the operator ORG is
// NOT the rank-ladder role `'staff'` below; the role is an org-manager RANK, the org is the operator
// org whose active membership activates cross-org manage-all. See the seam for the doctrine + slug.

/**
 * Roles allowed to manage an organization (member list, invites). Module-private: the ability layer
 * (packages/kit/src/core/abilities.ts) and callers consume the `canManageOrg` predicate below, not the raw list —
 * the last external use (org/invite's requireRole) is now authorize('Membership').
 */
const ORG_MANAGER_ROLES: readonly Role[] = ['admin', 'staff']

/** A role that manages a team (`canManageOrg`), as a notice to one of the two names it. */
export type ManagerRole = Extract<Role, 'admin' | 'staff'>

/**
 * Roles EVERY org manager may grant, staff included. Excludes admin, which only an admin grants (`grantableRoles`):
 * a manager must never mint a role above their own, and the API never accepts a role the caller cannot grant.
 */
export const ORG_ASSIGNABLE_ROLES: readonly Role[] = ['staff', 'member', 'guest', 'restricted']

export function isRole(value: string): value is Role {
    return (ROLES as readonly string[]).includes(value)
}

/**
 * Is `value` a role every org manager may grant (`ORG_ASSIGNABLE_ROLES`)? Narrower than `isRole`, which accepts
 * `'admin'`, and than `mayGrantRole` for an admin, who may grant admin too.
 */
export function isAssignableRole(value: string): value is Role {
    return (ORG_ASSIGNABLE_ROLES as readonly string[]).includes(value)
}

/**
 * Whether a member with `role` manages their team: an admin or staff, who invite people to it and manage its members. An
 * app's rule for an act only they may do asks this, with `sameOrg` and `!actor.restricted`.
 */
export function canManageOrg(role: Role): boolean {
    return ORG_MANAGER_ROLES.includes(role)
}

/**
 * The roles a member holding `actorRole` may grant, by invitation or by changing a member's role (safeinsights/sssb#123):
 * an admin every role that carries standing, admin included; staff, the other manager, the assignable roles
 * (`ORG_ASSIGNABLE_ROLES`, never admin, so no manager mints a rank above their own); anyone else none. `none` is never
 * granted: it is a fixed org source's placement, not a membership. The ability layer (`Membership` create and update),
 * the team screen and the static demo's twin all read this one list.
 */
export function grantableRoles(actorRole: Role): readonly Role[] {
    if (actorRole === 'admin') return ['admin', ...ORG_ASSIGNABLE_ROLES]
    if (actorRole === 'staff') return ORG_ASSIGNABLE_ROLES
    return []
}

/** Whether a member holding `actorRole` may grant `role` (`grantableRoles`). */
export function mayGrantRole(actorRole: Role, role: string): role is Role {
    return (grantableRoles(actorRole) as readonly string[]).includes(role)
}

/**
 * Whether a member holding `actorRole` may change the role of, or remove, a member holding `targetRole`, or revoke an
 * invitation offering it: an admin anyone's; staff anyone's but an admin's, so a manager below admin can never take
 * the org's admins away. Who the member is (never oneself) is the ability layer's to check, not this rank rule's.
 */
export function mayManageMemberWithRole(actorRole: Role, targetRole: Role): boolean {
    if (actorRole === 'admin') return true
    if (actorRole === 'staff') return targetRole !== 'admin'
    return false
}

/**
 * Whether a member is RESTRICTED: by their own `restricted` flag, or by holding the `restricted` role in
 * the org in question. This template has both readings. The seed sets both, while a real-mode invite
 * writes only the role, so reading the flag alone left a `restricted` invitee unrestricted. Both auth
 * adapters derive `AuthUser.restricted` and `getMember`'s standing through this one function.
 */
export function isRestricted(flag: boolean | undefined, role: Role): boolean {
    return flag === true || role === 'restricted' || role === 'none'
}
