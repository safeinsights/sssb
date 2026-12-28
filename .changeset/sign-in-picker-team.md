---
'@sssb/kit': patch
'@sssb/create': patch
---

### The simulated sign-in names a person's team where their tenant has more than one

**Kind.** scaffold

**Action.** optional

**What changed.** `PickerPerson` (`@sssb/kit/components/auth/people-picker`) takes an optional `teamName`, shown between
the role and the tenant. The static demo and the starter's sign-in page pass it where a person's tenant has more than
one team, so that two admins of one tenant's different teams no longer read the same; on a phone the row grows for it. An app that overrides the
`auth.personMeta` message overrides `auth.personMetaTeam` too.

**To adopt.** In your sign-in page (`src/app/[locale]/signin/page.tsx`), give each person
`teamName: teams.length > 1 ? teams.find((o) => o.slug === membership.orgSlug)?.name : undefined`, `teams` being your
seed's `organizations` of the person's `tenantSlug`. The page then names `organizations`, so add it to the sign-in
page's gate in `authz-exemptions.mjs` (`names: { ..., organizations: 'src/seed/index.ts' }`), or the `authz-mutations`
check fails.
