# Row locks no test could miss, and how to make an overlap certain

2026-12-25 · `test/overlap-locks` · safeinsights/sssb#1053

With line coverage of the kit's runtime at 95% (unit and contract runs together), the row locks behind four promises
could be taken out at once and every unit and contract test run against them still passed: a due webhook delivery
posted once (`packages/kit/src/db/webhooks.ts`), a due schedule spawned once (`packages/kit/src/db/schedules.ts`), a
job status moved once (`packages/kit/src/db/jobs.ts`), and two polls of a device login judged in turn
(`packages/kit/src/db/device-logins.ts`). Every one of those lines was covered. Coverage says a line ran, not that
anything would notice it gone.

`packages/kit/src/db/overlap.contract.test.ts` proves them on real Postgres, through both drivers. `Promise.all` over
two workers overlaps only when the scheduler is kind, so its helper makes the overlap certain: it holds the row on a
third connection, starts both workers, waits until `pg_stat_activity` shows both waiting on a lock, then lets go.
Without the `FOR UPDATE`, both workers have read the row as due by then and wait at their first write instead, so the
case fails every time. Each safeguard was taken out in turn and seen red on both drivers.

`packages/kit/src/db/migrate-down.test.ts` takes every framework migration back in turn and compares the schema,
function bodies included, with what stood before it. All are right; 0024's `down` does nothing by design, and the test
names it with that reason.
