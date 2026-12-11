---
'@sssb/kit': patch
---

### A scheduled tick that meets the database unavailable, or whose sweep cannot list the tenants, answers 503

**Kind.** operator

**Action.** none

**What changed.** A drain of the scheduled tick (schedules, job retries, webhook deliveries, personal-data requests)
that meets the database unavailable on a row (`DatabaseUnavailableError`: a throttled or timed-out statement on the
RDS Data API) now stops, and the tick answers 503 with `Retry-After` (`{ ok: false, error: 'database-unavailable' }`),
where it used to count every such row failed and answer 200. A schedule is no longer backed off for it, and a
personal-data erasure or export whose run meets it after starting is put back where it was, its attempt given back and
due at once (a held erasure at its hold's end), instead of being counted failed and backed off; a statement that ran
past its limit (`timed-out`) is the exception, since it may be the request's own, and keeps the attempt and the
backoff. SSSB's
in-process and CodeBuild runners' sweeps now throw when they cannot list the tenants or meet the database unavailable,
which the tick reports (`sweepFailed`, a 503), instead of answering 0. They also say how they ended
(`SweepOutcome` from `@sssb/kit/ports/jobs`: `failed`, `tenantsRead`, `stoppedBy`), and a sweep that ran out of time
before it read any tenant's jobs, after a wake that waited for the database, is reported in `starved`. `JobsPort.sweep`
may now return either a count, as before, or a `SweepOutcome`, so a jobs port of your own still compiles; code that
calls `sweep` and reads its answer as a number reads `failed` from an outcome. A tick may now fail where it used to
answer 200, so an alarm on the tick function fires on a database outage it used to hide.
