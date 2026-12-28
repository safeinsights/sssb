---
'@sssb/kit': minor
'@sssb/create': minor
---

### The conformance suite checks that the operator team exists

**Kind.** seam

**Action.** required

**What changed.** A new conformance check, `operator-team`, fails an app whose `staffOrgSlug` names no team of its
seed, a team in which no seed person has standing (any role but `none`), or a team nobody can act in (its tenant is
not seeded, it is not a single tenancy's tenant though the seed has that one, or the only people are in a second tenant's team of that slug): such an app has no operators, and until now
every gate passed. It passes under a fixed org source (`params.auth.orgSource: 'fixed'`), which has no operators.

**To adopt.** If `src/sssb.conformance.test.ts` goes red on `operator-team`, set `staffOrgSlug` in
`src/app-config/abilities.ts` to your operators' team, and give the seed that team with a person in it. Check the value
your deployment runs with too: the operators are the members of the identity provider's organization with that slug.
An app that wants no operator team opts out with its reason: `optOut: { 'operator-team': '<why>' }`.

**Now deletable.** A hand-written test that the operator team's slug is one of the seed's teams.
