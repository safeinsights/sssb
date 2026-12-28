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
- **One slug in several tenants passes**: each such team is the operator team of its own tenant.

Not decided here: which tenant the operators' team belongs in when nobody can be asked (safeinsights/sssb#1163).
