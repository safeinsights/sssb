---
'@sssb/kit': minor
---

### `JobsPort.sweep` may answer a `SweepOutcome` instead of a count

**Kind.** seam

**Action.** required

**What changed.** `JobsPort.sweep` (`@sssb/kit/ports/jobs`) is now `Promise<number | SweepOutcome>`, where it was
`Promise<number>`. SSSB's in-process and CodeBuild runners answer a `SweepOutcome` (`failed`, `tenantsRead`,
`stoppedBy`), so the scheduled tick can tell a sweep that ran out of time before it read any tenant's jobs from one that found nothing
lost.
A jobs port of your own that answers a count still compiles and is read as before.

**To adopt.** Nothing, unless your app's code calls `sweep` itself and reads its answer as a number: that code stops
compiling on this release. Narrow the answer: `const failed = typeof r === 'number' ? r : r.failed`.
