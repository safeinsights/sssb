---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### The scheduled tick wakes the database first, and answers 503 when it cannot finish

**Kind.** operator

**Action.** optional

**What changed.** On a cluster that pauses (Aurora Serverless v2 at minimum capacity 0), the tick's first database call
waited for the resume, 12 to 14 seconds, past the schedules' 6-second window, so a cold tick spawned nothing and still
answered 200. The tick now wakes the database first (one small read) and counts the sweep's, the schedules' and the
retries' windows from its answer; no delivery starts after 16 seconds from the request's start, and nothing else after
18, so a tick still ends inside the server's 30 seconds. A tick on a database that is up runs as before. The tick's
JSON gains `wakeMs`. `runScheduledTick` (`@sssb/kit/server-lib/scheduled-tick`) now throws `DatabaseUnavailableError`
when the wake fails or does not answer by 18 seconds (nothing ran), and `ScheduledTickIncompleteError` when the tick ran
but a wake of a second or more left a drain no time to start anything, or the jobs port's sweep threw. The new
`scheduledTickResponse` answers those with a 503 and `Retry-After: 5`, and `SssbApp`'s tick function invokes the
server once more after it (after a 500 too, which is what a route that calls `runScheduledTick` itself now answers);
its timeout is now two minutes.

**To adopt.** Make the cron route one line, so a failed tick is a 503 the scheduler retries rather than a 500:

```ts
import { scheduledTickResponse } from '@sssb/kit/server-lib/scheduled-tick'
import { withWebhookSecret } from '@sssb/kit/service-auth/webhook'

export const POST = withWebhookSecret(() => scheduledTickResponse())
```

The route's test: a test that matches the whole body with `toEqual` adds `wakeMs: expect.any(Number)` (one that uses
`toMatchObject` needs nothing). If the test mocks `@sssb/kit/adapters/index`, the tick now calls the database's
`ready()` and reads one row of `tenants` before anything else, so the mock's `db` must be a working one (the fake database is).
To pin the new answer, hand the mock a database whose `ready()` rejects and expect a 503 with `retry-after: 5` and
`{ ok: false, error: 'database-unavailable' }`. A scheduler of your own that POSTs the route should run it again on a 503. On a cluster that pauses, keep `DATABASE_RESUME_BUDGET_MS` at its default where the tick runs: above about 20
seconds a cold tick has no time left.

**Now deletable.** A warm-up call or a separate earlier schedule that wakes the database before the tick.
