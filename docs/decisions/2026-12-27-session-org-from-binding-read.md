# The session's team comes from the auth port's own read

2026-12-27 · `feat/session-org-from-binding-read` · safeinsights/sssb#1232

Under the provider's organizations the auth port reads the active team's row, with its tenant, to check its binding.
Routes then read the tenant and the team again, one call each. On the RDS Data API those were 2 of a warm list's 7 calls.

- **The row is kept on the user object.** The port keeps the row it accepted in a `WeakMap` keyed by the `AuthUser` it
  returns, and `sessionOrgOf(db, user)` and `sessionTenantOf(db, user)` (`@sssb/kit/db/session-scope`) answer from it.
  The row goes when the object does, and only code handed that object can reach it.
- **Refused: a memo for the request (`AsyncLocalStorage`).** A route handler has no safe place to open
  one, and `enterWith` would carry it into work that outlives the request (`after()`, the in-process job runner).
- **When it does not answer, it reads**, through `tenantIdForSlug` and `orgIdForSlug`, which keep their notes: no row
  kept (a copy, a fixed org source, a refused binding), slugs on the user that are not the row's, another database, or
  a write of the kit's to `organizations` or `tenants` since the row's read began. A test lists the kit's writers. The
  count is this process's: a write by another instance or an operator is not seen, and the kept row then lives as long
  as the user object, a request.
- **A change of team or an accepted invitation drops nothing.** Neither writes those tables, and the user in hand still
  names the team it was read in; the next request makes a new one.
- **The binding read notes its rows for `authorize`**, bound or not, as every lookup does. So the session's own id, however
  an app came by it, passes on a fresh instance under the provider's organizations. It is the row just read, so nothing is
  granted that was refused for cause; a stale id is now refused there sooner. The `org-id-sources` check
  counts `@sssb/kit/db/session-scope` among the kit's lookups, and is otherwise unchanged.
- **A slug that moves to another team during a request.** The lookups would answer the new holder's id for a role held in
  the old one. The kept row answers the team the role came from, and `authorize` refuses it once any read has seen the
  slug move. So a kept row is never noted again when it answers.
- **Two lookups, not one with both parts**, since a person's notifications and tokens need the tenant and may have no team.
  A missing tenant and a missing team are the one null, so the routes' `unknown tenant` answer is gone.
- **Left: a fixed org source still makes the two calls.** One joined read would make it one, but it would bypass the two
  lookups apps mock in their route tests.
