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

**To adopt.** If `src/sssb.conformance.test.ts` goes red on `operator-team`, first see which side is wrong. Where
`staffOrgSlug` (`src/app-config/abilities.ts`) names your real operators' organization, leave it, and add that team to
the seed with a person in it. Otherwise set it to your operators' team. Never name a customer's team to make the check
pass: everyone with standing there would manage everything in its tenant. Check the value
your deployment runs with too: the operators are the members of the identity provider's organization with that slug.
An app that wants no operator team opts out with its reason, `optOut: { 'operator-team': '<why>' }`, **and sets
`staffOrgSlug` to a value no team's slug can be**, `'(no operator team)'` say. The opt-out alone leaves the slug live: the
first customer's team that takes it becomes an operator team.

**Now deletable.** A hand-written test that the operator team's slug is one of the seed's teams.
