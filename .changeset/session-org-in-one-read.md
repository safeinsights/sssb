---
'@sssb/kit': minor
---

### A unit test that mocks SSSB's tenant or org lookup must also mock `orgBindingsForSlugs`

**Kind.** seam

**Action.** required

**What changed.** This reaches your tests under either org source, since a test that mocks the auth port keeps no team
row. In a deployment it changes every request under a fixed org source, and under the provider's organizations only one
whose `user` is a copy, or that follows a write to a team or tenant row. In those, `sessionOrgOf` (`@sssb/kit/db/session-scope`), and `requirePersonCaller` through it, made two reads one after the other.
It makes one, with `orgBindingsForSlugs` from `@sssb/kit/db/org-lookup`, and asks `tenantIdForSlug` and `orgIdForSlug` only
where that finds nothing: a session whose team or tenant has no row costs one read more than before. What it answers, and
what `authorize` accepts after it, are unchanged.

**To adopt.** Nothing in the app's own code. A unit test that mocks `@sssb/kit/db/tenant-lookup` or
`@sssb/kit/db/org-lookup`, and reaches `sessionOrgOf` (in your route, or in a handler of SSSB's you mount), must also mock
`orgBindingsForSlugs` from `@sssb/kit/db/org-lookup` to find nothing. The two lookups you mock then answer as before.
Add it to what your `org-lookup` mock already returns, keeping its other exports:

```ts
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug, orgBindingsForSlugs: async () => [] }))
```

A test that mocks `tenant-lookup` alone mocks `org-lookup` too, with both names.

Without it, a mock that lists its exports fails with
`No "orgBindingsForSlugs" export is defined on the "@sssb/kit/db/org-lookup" mock`. One that
spreads the real module, or a test that mocks `tenant-lookup` alone, runs the real read: over a stand-in database it
fails (`db.ready is not a function`), and over the simulated one the id of the seed's own team comes back, where it has
one, in place of your mock's. In the generated app, `src/app/api/items/route.test.ts` and
`src/app/api/personal-data/personal-data-routes.test.ts` each need `orgBindingsForSlugs` in their mock.

A test of yours that holds an exact number of calls (`emulatedDataApi`) needs a lower one: one fewer with a stand-in for
the auth port, and fewer again where the route makes a read that "Fewer RDS Data API calls for the agreements gate, the
bell and other single reads" names.
