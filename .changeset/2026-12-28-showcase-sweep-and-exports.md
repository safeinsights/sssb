---
'@sssb/kit': patch
---

### The guide's nightly sweep reads one clock, and `listJobs` can leave out scheduled jobs

**Kind.** none

**Action.** none

**What changed.** The sweep the app guide's jobs topic prints judged `updated_at`, which SQL's `now()` had written on
real time, against the Simulator's world clock, so under `pnpm dev`, once the clock had been moved more than the sweep's
30 days, it closed records touched a day before. It now writes the column from the clock it reads, and the guide says
every writer of that column must. A deployment has one clock and was never affected. `listJobs` (`@sssb/kit/db/jobs`)
also takes `requestedOnly`, which keeps the jobs a person asked for, filtered before `limit` counts.

**To adopt.** Nothing is required. If you copied the sweep, set `updated_at` to `(db.now?.() ?? new Date()).toISOString()`
(the column's type deciding the form) in each insert and update of the records it judges, the sweep's own included, in
place of `sql` `now()` and the column's default. Only `pnpm dev` and other simulated worlds behave differently.

**Now deletable.** A list of recent jobs of your own that over-fetches `listJobs` to drop the scheduled ones afterwards.
