/**
 * What binds the org a session route hands `authorize(user, activeOrgId, …)` to the session itself
 * (safeinsights/sssb#377). A person's role comes from their session's ACTIVE org (`user.orgSlug`), so the org the
 * actor is judged in must be that org, never one the request names. `authorize` is synchronous and the session carries
 * the org's slug, not its row id, so it cannot look the id up itself; instead the kit's own lookups
 * (`tenantIdForSlug`, `orgIdForSlug`, `orgIdentityForSlug`, `orgIdentityForId`, and `orgBindingsForSlugs`, through which
 * the auth port reads the session's team, and `sessionOrgOf` and a first sighting read it under a fixed org source) note
 * here every row they read, and {@link isSessionOrg} accepts an id only
 * when the row it names is the session's active org in the session's tenant.
 *
 * INTERNAL: no `exports` entry of `@sssb/kit` reaches this module. Outside the kit a row is noted only through
 * `noteSessionOrg` (`@sssb/kit/testing/session-org`), for a unit test that mocks the lookups, and every row forgotten
 * only through `forgetSessionOrgFacts` beside it, for a route test of a fresh instance; nothing yet fences that
 * subpath to tests (safeinsights/sssb#782). What it holds is a fact about a row (this id is the org with this slug in
 * this tenant; this slug is the tenant with this id), never a grant to anyone: whoever's lookup put it here, it is
 * checked against the session in hand. A row is noted again on every read, so a fact is as fresh as the last read, and
 * the session's slugs are read in each request before it authorizes: by the auth port, or by the route's lookup. The
 * maps hold one entry per org, per tenant and per org slug the process has read, which the database bounds (an old
 * slug's entry stays until that slug is read again or its org is read under another).
 *
 * "The process", here and in what says so elsewhere, is this copy of the kit: a server loads one for pages and one for
 * route handlers, a request is served by one of them throughout, and what one notes the other does not know. The maps
 * are never shared through `../core/process-state.ts`, since `authorize` rests on them
 * (docs/decisions/2026-12-27-process-wide-state.md in SSSB's repository). Only the count of writes
 * below is the whole process's.
 */

/** Each org row read: its tenant's id and its slug, by its id. What tells a slug apart from another org's id. */
const orgs = new Map<string, { tenantId: string; slug: string }>()
/**
 * The id the latest read gave each slug, by tenant and slug. Overwritten on every read of the slug and dropped when a
 * lookup by slug finds no row, so an org deleted, or renamed off its slug, stops counting as that slug's org once the
 * slug is read again, or the org is read under its new slug; each request of the session reads its slug before it
 * authorizes. This is what an id is checked against.
 */
const current = new Map<string, string>()
/** Each tenant row read: its id, by its slug. Null once a lookup of a slug noted here found no row. */
const tenants = new Map<string, string | null>()

const slugKey = (tenantId: string, slug: string) => `${tenantId}\u0000${slug}`

/** Notes an `organizations` row a kit lookup read. */
export function noteOrgRow(row: { id: string; tenantId: string; slug: string }): void {
    // A row read under another slug than before was renamed: its old slug no longer names it.
    const before = orgs.get(row.id)
    if (before !== undefined && (before.tenantId !== row.tenantId || before.slug !== row.slug)) {
        const old = slugKey(before.tenantId, before.slug)
        if (current.get(old) === row.id) current.delete(old)
    }
    orgs.set(row.id, { tenantId: row.tenantId, slug: row.slug })
    current.set(slugKey(row.tenantId, row.slug), row.id)
}

/** Notes that a kit lookup found no org with this slug in this tenant: its last id no longer counts. */
export function noteNoOrgForSlug(tenantId: string, slug: string): void {
    current.delete(slugKey(tenantId, slug))
}

/**
 * Forgets every row noted, as a fresh server instance starts with none: for `forgetSessionOrgFacts`
 * (`@sssb/kit/testing/session-org`), a route test's model of a cold instance (safeinsights/sssb#949).
 */
export function forgetNotedRows(): void {
    orgs.clear()
    current.clear()
    tenants.clear()
    noteOrgWrite()
}

/** Notes a `tenants` row a kit lookup read. */
export function noteTenantRow(row: { id: string; slug: string }): void {
    tenants.set(row.slug, row.id)
}

/**
 * Notes that a kit lookup found no tenant with this slug: the last id read for it no longer counts, nor does any org of
 * a session that carries it (safeinsights/sssb#1331). A slug never noted is left out, since it may be anything a
 * request named.
 */
export function noteNoTenantForSlug(slug: string): void {
    if (tenants.has(slug)) tenants.set(slug, null)
}

/**
 * Whether `org` names the session's active org: its slug (`user.orgSlug`, the anchor `canInActiveOrg` uses), or the id
 * the latest kit lookup of that slug, in the tenant `user.tenantSlug` names, read for it. False for anything else:
 * another org's slug or id, an id no kit lookup has read, an id read for an org of the same slug in another tenant, the
 * id of an org that the slug named before a later read gave it another (or none), and any id once the latest read of the
 * tenant's slug found no tenant. The slug itself is refused when
 * it is also the id of a row of another org that a lookup has read (a slug is free text); one this process has not read
 * is not known to be another org's, and is accepted as the slug. A person in no org (`orgSlug` '') is matched only by
 * ''. `abilityActorFromUser` asks this only of a person with standing.
 */
export function isSessionOrg(user: { orgSlug: string; tenantSlug: string }, org: string): boolean {
    // The slug itself, unless it is also the id of a row of another org (a slug is free text).
    if (org === user.orgSlug) {
        const row = orgs.get(org)
        return row === undefined || row.slug === user.orgSlug
    }
    if (user.orgSlug === '') return false
    const tenantId = tenants.get(user.tenantSlug)
    return typeof tenantId === 'string' && current.get(slugKey(tenantId, user.orgSlug)) === org
}

/**
 * Why {@link isSessionOrg} refused `org`, when the cause is that this process has not read what it needs: the
 * session's tenant (`'unread-tenant'`) or the org id (`'unread-org'`), as when an app resolves either with a query of
 * its own or takes it from a lookup cached across requests, which never runs the kit's lookup on a fresh instance.
 * Null when the refusal is the ordinary one (another org's slug or id, which a lookup did read).
 */
export function unreadSessionOrg(
    user: { orgSlug: string; tenantSlug: string },
    org: string,
): 'unread-tenant' | 'unread-org' | null {
    if (org === user.orgSlug || user.orgSlug === '') return null
    if (!tenants.has(user.tenantSlug)) return 'unread-tenant'
    return orgs.has(org) ? null : 'unread-org'
}

/**
 * How many times the kit has written `organizations` or `tenants` in this process, shared by every copy of this module
 * in it (a bundler may load several). A row kept below answers only while the count is what it was when the row's read
 * began, so a write drops every kept row, one read before the write and kept after it included.
 */
const WRITES = Symbol.for('@sssb/kit/db/session-org:writes')

export function orgWrites(): number {
    return ((globalThis as Record<symbol, unknown>)[WRITES] as number | undefined) ?? 0
}

/**
 * Drops every kept row: called after each write of the kit's to `organizations` or `tenants`, whether or not it held, and
 * when the noted rows are forgotten. A write by another server instance or an operator is not seen here: a kept row then
 * answers for as long as its user object lives, and `authorize` refuses its id once a read has given the slug another.
 */
export function noteOrgWrite(): void {
    ;(globalThis as Record<symbol, unknown>)[WRITES] = orgWrites() + 1
}

/** The org row the auth port accepted for a session, as its binding read found it. */
interface KeptOrg {
    id: string
    slug: string
    tenantId: string
    tenantSlug: string
    /** The database the row was read from. */
    db: object
    /** {@link orgWrites} when the read began. */
    asOf: number
}

/**
 * The row the auth port accepted for each `AuthUser` it returned (safeinsights/sssb#1232). KEYED ON THE USER OBJECT, never
 * on a slug, a request or the process: each resolution of a session makes an object of its own, so a row is reached
 * only by the code that was handed that object, and goes when the object does.
 */
const kept = new WeakMap<object, KeptOrg>()

/** Keeps the row the auth port accepted for `user`, the object it is about to return. */
export function keepSessionOrg(user: object, row: KeptOrg): void {
    kept.set(user, row)
}

/**
 * The row kept for `user`, or null, when the caller reads it. It answers only for the tenant and org slugs `user` carries
 * now, from the database it was read from, and until the kit next writes an org or tenant row. It does not note the
 * row again: the binding read did, and a lookup since may have read a newer one, which is what `authorize` must judge by.
 */
export function keptSessionOrg(
    db: object,
    user: { orgSlug: string; tenantSlug: string },
): { id: string; slug: string; tenantId: string } | null {
    const row = kept.get(user)
    if (row === undefined) return null
    if (row.slug !== user.orgSlug) return null
    if (row.tenantSlug !== user.tenantSlug) return null
    if (row.db !== db) return null
    if (row.asOf !== orgWrites()) return null
    return { id: row.id, slug: row.slug, tenantId: row.tenantId }
}
