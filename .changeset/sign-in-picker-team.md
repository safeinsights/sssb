---
'@sssb/kit': patch
'@sssb/create': patch
---

### The simulated sign-in names a person's team where their tenant has more than one

**Kind.** scaffold

**Action.** optional

**What changed.** `PickerPerson` (`@sssb/kit/components/auth/people-picker`) takes an optional `teamName`, shown between
the role and the tenant. The static demo passes it where the signed-in-as person's tenant has more than one team, and so
does the starter's sign-in page, so that two admins of one tenant no longer read the same.

**To adopt.** In your sign-in page (`src/app/[locale]/signin/page.tsx`), give each person
`teamName: teams.length > 1 ? teams.find((o) => o.slug === membership.orgSlug)?.name : undefined`, `teams` being your
seed's `organizations` of the person's `tenantSlug`. The page then names `organizations`, so add it to the sign-in
page's gate in `authz-exemptions.mjs` (`names: { ..., organizations: 'src/seed/index.ts' }`), or the `authz-mutations`
check fails.
