# The operator team resolves: a conformance check over the seed

2026-12-28 · `feat/operator-team-resolves` · safeinsights/sssb#1335

A `staffOrgSlug` that named no team passed every gate, and the app then had no operators. Decided:

- **A conformance check, `operator-team`, not an assertion in the starter's tests**, so an app already generated gets
  it on upgrade. It holds two things: a seed team has the slug, and a seed person of that team's tenant has standing in
  it (any role but `none`, which is what `manageAll` asks).
- **The seed is what it reads.** A deployment's teams are the identity provider's, which no test can read, so a
  correct check here does not prove the provider holds an organization of that slug.
- **It passes under a fixed org source**, whatever the slug names. Nobody is an operator there: everyone is placed in
  one home org with `none` or `restricted`, and the pairing of that org with the staff org under `restricted` is
  refused at boot (`fixedOrgProblem`). Failing such an app would ask it to invent a team nobody can act in. The source
  is read from `params.auth.orgSource`, as `audit-seam` reads it; an app that sets `AUTH_ORG_SOURCE` by other means,
  declaring `provider` there, is checked as `provider`.
- **No new way to declare "no operator team"**: the suite's `optOut`, with its reason, is that.
- **One slug in several tenants passes, but one of those teams is what is judged**: the first the seed lists under a
  tenant the seed has. The simulated world binds the provider's one organization of a slug to that row, and the members
  of the others are placed in no org, so a person in a later one alone is not an operator there.
- **A single tenancy's team must be that tenant's, where the seed has that tenant** (`params.auth.tenancy` and
  `tenantSlug`): it admits nobody else. A seed with none of that tenant is passed over, since an app may keep demo
  tenants while each deployment names its own, and the simulated world reads only `AUTH_TENANCY`.
  A team whose tenant the seed lacks fails too, since the seeder never makes it. Both came out of review.

Not decided here: which tenant the operators' team belongs in when nobody can be asked (safeinsights/sssb#1163).

**Later the same day, from the agent trial** (safeinsights/sssb#1373): an opt-out leaves `staffOrgSlug` live, and the match
is on the slug alone, so a customer's team that takes a usable one becomes an operator team. The check's message, the guide
and the release note now say to set a value no team's slug can be. Letting the seam say "no operators" is that issue's.

**Since then (2026-12-29):** the seam can say it. `staffOrgSlug: null` is an app with no operators, and passes the check with no
opt-out (`docs/decisions/2026-12-29-no-operators.md`).
