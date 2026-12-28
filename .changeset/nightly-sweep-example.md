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
It also says where a job's
payload goes, to a service caller and into a CodeBuild build's environment as plain text, so it carries ids only.
