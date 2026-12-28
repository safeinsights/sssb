---
'@sssb/kit': patch
'@sssb/create': patch
---

### The guide has a complete nightly sweep to copy

**Kind.** none

**Action.** none

**What changed.** The jobs topic prints a whole handler for a sweep a schedule starts, one SSSB's reference app runs: the
team's day, batched changes with their audit rows, and the notice to the team's admins and staff. It names
`SCHEDULER_AUDIT_ACTOR` (`@sssb/kit/core/audit`) as the actor a scheduled run records, and says which `jobNotify` keeps
the team from being told twice. `/sssb:new-job` points to it, and cites a handler's test where it cited another file's.
If a jobs route of yours takes the kind from its request and checks it with `isJobKind` alone, as SSSB's reference app's
did, any member who may start a job may start every registered kind: name the kinds a person may start, before you
register one only a schedule should.
