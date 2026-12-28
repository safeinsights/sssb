---
'@sssb/kit': minor
'@sssb/create': minor
'@sssb/tools': minor
---

### A route can take the session's team and tenant ids without reading them again

**Kind.** scaffold

**Action.** required

**What changed.** The auth port reads the session's team, with its tenant, on every request, and a route then read both
again with `tenantIdForSlug` and `orgIdForSlug`. `sessionOrgOf(db, user)`, from the new `@sssb/kit/db/session-scope`,
answers `{ id, slug, tenantId }` from the port's own read, so a list makes one call before its query where it made three;
`sessionTenantOf(db, user)` answers the tenant alone. SSSB's handlers, `requirePersonCaller` and the generated app's
items route use them. Where the port read no team (a fixed org source), they read as before. The two older lookups are
unchanged. The items route's 404 now says `unknown org` for a tenant with no row too. The port's read also counts as the
kit's for `authorize`: under the identity provider's organizations, the session's own org id passes on a fresh server
instance however your app came by it, and a stale one is refused on the next request.

**To adopt.** Required only of an app whose route test mocks `orgIdentityForSlug` and not `orgIdForSlug` for
`requirePersonCaller`, which now calls the second: mock `orgIdForSlug` instead. A route test that mocks `tenantIdForSlug` and
`orgIdForSlug` needs no change. The rest is optional. In each route or page that reads both for the signed-in person, pass the `user` the auth port returned,
itself and not a copy:

```ts
import { sessionOrgOf } from '@sssb/kit/db/session-scope'

const user = await auth.requireUser()
const org = await sessionOrgOf(db, user)
if (!org) return Response.json({ error: 'unknown org' }, { status: 404 })
authorize(user, org.id, 'read', { type: 'Item', orgId: org.id })
// then db.withTenant(org.tenantId, …)
```

If your app still has the generated Items example and you mean to remove it, run `sssb remove-items` before you upgrade:
the new command expects the new items route, and otherwise refuses, naming the file. Once you have upgraded, replace
`src/app/api/items/route.ts` with
[this release's](https://github.com/safeinsights/sssb/blob/v0.41.0/apps/starter/src/app/api/items/route.ts) before you
run it: the lines above are only part of what changed there (the imports, the POST and its audit row did too). If you
keep Items, that file is the worked example of this change, and your route works without it.

**Now deletable.** A helper of your own that resolves the session's tenant and team ids with the two lookups, passes them
along to save reading them again, or keeps them for the request. Keep one that resolves a team for a token, a job or an
inbound email.
