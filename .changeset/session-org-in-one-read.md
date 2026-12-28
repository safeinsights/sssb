---
'@sssb/kit': minor
---

### Under a fixed org source, `sessionOrgOf` reads the tenant and the team in one call

**Kind.** seam

**Action.** required

**What changed.** Where the auth port kept no team row for the person, which under a fixed org source is every request,
`sessionOrgOf` (`@sssb/kit/db/session-scope`), and `requirePersonCaller` through it, made two reads one after the other.
It makes one, with `orgBindingsForSlugs` from `@sssb/kit/db/org-lookup`, and asks `tenantIdForSlug` and `orgIdForSlug` only
where that finds nothing: a session whose team or tenant has no row costs one read more than before. What it answers, and
what `authorize` accepts after it, are unchanged.

**To adopt.** Nothing in the app's own code. A unit test that mocks `@sssb/kit/db/tenant-lookup` or
`@sssb/kit/db/org-lookup`, and reaches `sessionOrgOf` (in your route, or in a handler of SSSB's you mount), must also mock
`orgBindingsForSlugs` from `@sssb/kit/db/org-lookup` to find nothing. The two lookups you mock then answer as before:

```ts
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug, orgBindingsForSlugs: async () => [] }))
```

Without it, a mock that lists its exports fails with `No "orgBindingsForSlugs" export is defined on the mock`. One that
spreads the real module, or a test that mocks `tenant-lookup` alone, runs the real read: over a stand-in database it
fails (`db.ready is not a function`), and over the simulated one the id of the seed's own team comes back, where it has
one, in place of your mock's. In the generated app, `src/app/api/items/route.test.ts` and
`src/app/api/personal-data/personal-data-routes.test.ts` each need `orgBindingsForSlugs` in their mock.

A test of yours that counts a route's calls (`emulatedDataApi`) with a stand-in for the auth port finds one fewer: lower its
number.
