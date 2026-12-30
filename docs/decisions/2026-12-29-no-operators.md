# An app can say that it has no operators

2026-12-29 · `feat/no-operators-and-zone` · safeinsights/sssb#1373

An app that wanted no operators opted out of the `operator-team` check, and its `staffOrgSlug` stayed live: the match is on
the slug alone, so the first customer's team to take it became an operator team. `staffOrgSlug: null` now says it.

- **One reader.** Several of the kit's modules compared the seam's value themselves. `@sssb/kit`'s `core/operator-org.ts` is now the only
  one that reads it, and the rest ask `isOperatorOrg(slug)` or take its answer. With `null` it answers no for every slug, a
  missing or empty one on a session among them. A test fails a second reader, and a drill takes the `null` case out. It is not a
  published subpath: an app compares its own constant with a team's slug, a string, which `null` never equals.
- **An empty slug is refused, not read as "none".** A session in no team names its team `''`. Such a session has the role
  `none`, which wields nothing, so an empty slug made nobody an operator; but nobody who writes one can have meant it.
  It throws where the auth port is built, which a real-mode `next build` does, so the app does not build for a deployment, and the
  conformance check fails. It throws under a fixed
  org source too, where the slug decides nothing, so that there is one rule. The value is read on each call and not as the
  module loads: an app's seam may import a kit module that reaches this one, and would then find its own constant unset.
- **The check needs no opt-out for this.** The opt-out still works, and so does a slug no team can have, which 0.43.0's
  notes advised. The check's message now points at `null`, and says what an opt-out leaves.
- **What only operators do, nobody does.** Approving, resuming and cancelling another person's erasure, starting one, and
  finding a disputed acceptance are refused to everyone. A stuck erasure leaves its audit event, with `told: 0`, and its log
  line, as under a fixed org source. Two settings make no sense there, `selfErase: 'request'` and `notifyDuringHold:
'operators'`. No check fails them: an app may approve through a route of its own, on a subject of its own, and SSSB
  cannot see that. The guide says it instead.
- **A request by a person in no team, and an erasure the replay after a restore opens again, is recorded on the tenant's first
  team's trail**, by slug: the fallback that was there for a tenant with no operator team. With `null` it is every tenant's. An audit row names a team, so it must go on one.
- **The generated app keeps its operator team.** Whether an app should start with none, and where the operators' team goes when
  every tenant is a customer's (safeinsights/sssb#1163), are not decided here.
