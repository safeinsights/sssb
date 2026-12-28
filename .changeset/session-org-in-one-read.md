---
'@sssb/kit': minor
---

### Under a fixed org source, `sessionOrgOf` reads the tenant and the team in one call

**Kind.** seam

**Action.** required

**What changed.** Where the auth port kept no team row for the person, which under a fixed org source is every request,
`sessionOrgOf` (`@sssb/kit/db/session-scope`), and `requirePersonCaller` through it, made two reads one after the other.
It makes one, with `orgBindingsForSlugs` from `@sssb/kit/db/org-lookup`, and asks `tenantIdForSlug` and `orgIdForSlug` only
where that finds nothing. What it answers, and what `authorize` accepts after it, are unchanged.

**To adopt.** Nothing in the app's own code. A unit test that replaces `@sssb/kit/db/org-lookup` with a mock of
`orgIdForSlug` alone, and reaches `sessionOrgOf` (in your route, or in a handler of SSSB's you mount), fails with
`No "orgBindingsForSlugs" export is defined on the mock`. Have the mock find nothing there, and the two lookups you mock
answer as before:

```ts
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug, orgBindingsForSlugs: async () => [] }))
```

The generated app's `src/app/api/items/route.test.ts` and `src/app/api/personal-data/personal-data-routes.test.ts` each
need that line.
