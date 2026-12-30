# `notifyAdmins` keeps telling staff, and the guide's nightly sweep is a job the showcase runs

2026-12-27 · `docs/admin-notices-nightly-sweep` · safeinsights/sssb#1268, safeinsights/sssb#1269

An agent trial found that the docs say "admins" where `notifyAdmins` tells admins and staff, and that the commonest job,
a nightly sweep that tells a team's managers, had no complete example.

- **The behaviour stays and the words change.** Dropping staff would silently stop notices teams get today, job
  completions among them. There is no `roles` option: `members` is the caller's to filter, and
  `members.filter((m) => m.role === 'admin')` tells the admins alone. The generated seed gets a person with the role
  `staff`, so an app's own world shows who is told.
- **A handler gets its day from the calls it makes now; no `ctx.today()`.** The day is `db.now?.() ?? new Date()` read in
  `orgTimeZone`, else the deployment's zone, else UTC: three lines, copied whole from the guide. A helper would be a new
  public name, and would have to choose for every app whether the deployment's zone counts. The deployment's zone
  reaches a handler through `appContext`, since a handler may not import `config/params.ts`. The day is formatted with the
  `sv-SE` locale, whose short date is `YYYY-MM-DD`; the showcase's test pins it.
- **`SCHEDULER_AUDIT_ACTOR` is for an app's handlers too**, for a change made in a run a schedule started. The audit list
  labels it, offers it in the actor filter and finds it by its label. A `system:` name of an app's own reads "System",
  is in neither, and cannot be given a label: the catalog's `auditTrail.systemActors` is SSSB's, and an app may only
  override keys it has. Neither is ever a person's id, so an erasure leaves both. A change made in a run a person
  started is that person's.
- **The sweep is the showcase's `close-idle-tickets`**, not the fixture's: a ticket that has waited on its customer for
  30 of the team's days is resolved, and `tickets.closed` tells the team's admins and staff how many. The guide prints the
  handler as it is, and `tests/docs/guide-snippets.test.ts` fails when the two differ. It is printed once, in the jobs
  topic; `/sssb:new-job` points there, so there is one copy to keep.
- **30 days, not fewer**, because a spec that moves the world clock (the erasure's, 16 days) must not close the seeded
  waiting ticket under the specs after it.
- **The static demo has the sweep's schedule and not its effect.** Its world runs a job's status timeline and never a
  handler. The demo's tickets are at most days old, so a sweep there would find nothing until the clock had moved a month.
- **It reads whom to tell before it changes anything, and closes at most 2,000 tickets a run.** Read afterwards, a member
  list the identity provider did not answer would fail the run with the tickets closed and nobody told, and the next
  night would find nothing to count. That is one call to the provider for each team each night, quiet ones too.
  When a batch fails after others committed, a `finally` still tells the managers what those closed. A run cut off at the
  server's limit tells nobody; the bound is what makes that unlikely.
- **A person cannot start it.** The showcase's `POST /api/jobs` took any registered kind, so a member could have run the
  sweep with "The scheduler" on the trail. It now takes the kinds in `startableJobKinds`, which leaves out SSSB's
  `digest-email` too, and it writes `requestedBy` into the payload from the session, over anything the body names, since a
  handler that records who asked has only the payload to read it from.
- **Its row lock is proved on real Postgres** (`apps/showcase/tests/contract/close-idle-tickets.contract.test.ts`, drill
  `sweep-ticket-lock`): a ticket someone reopens while the sweep waits on it stays open.

## Addendum, 2026-12-28: the static demo has the sweep's effect

safeinsights/sssb#1270 gave `useDemoWorld` an `onJobCompleted` callback, so the bullet above on the static demo no longer
holds: `apps/showcase/src/demo-static/close-idle-tickets.ts` resolves a team's tickets that have waited 30 days, as the
scheduler, and tells its admins and staff. A viewer sees it by moving the clock on five weeks. It differs from the handler
in one thing: its day is UTC's, since the demo keeps no team's zone.
[`2026-12-28-test-helpers-and-demo-job-effects.md`](./2026-12-28-test-helpers-and-demo-job-effects.md) has the design.

**Since then (2026-12-29):** `notifyAdmins` takes a `role`, which tells a team's admins alone, or its staff alone, with no list to
filter (safeinsights/sssb#1372). Without one it still tells both.
