---
'@sssb/kit': patch
---

### The simulated sign-in picker shows a team's current name, and how many more teams a person has

**Kind.** scaffold

**Action.** optional

**What changed.** After a team was renamed, the simulated sign-in page still showed its seeded name, and it named only a person's first team, so an admin of two read as the admin of one. `listAllPeople` (`@sssb/kit/adapters/fake/auth`) now gives a membership of a renamed team its new `orgName`, `PickerPerson` (`@sssb/kit/components/auth/people-picker`) takes an optional `moreTeams`, and the picker says how many more teams a person has, in the static demo too (which already showed a renamed team's new name).

**To adopt.** In `src/app/[locale]/signin/page.tsx`, name the team by the membership's `orgName`, else the seed's (`membership.orgName ?? teams.find((o) => o.slug === membership.orgSlug)?.name`), and pass `moreTeams: p.memberships.length - 1`. The page reads nothing new, so its entry in `authz-exemptions.mjs` stays as it is.
