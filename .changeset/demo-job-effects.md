---
'@sssb/kit': minor
'@sssb/create': minor
---

### The static demo can apply a job's effect

**Kind.** none

**Action.** none

**What changed.** `useDemoWorld({ onJobCompleted })` is called once for each job that ends completed in the static demo, whoever started it, so a composition root can apply what the job's handler does to the demo's own rows. It is handed the job (`DemoCompletedJob`: its kind, id, team, who started it and the world's time) and the world's `logAudit`, `notifyAdminsOf` and `notifyMemberOf`. `logAudit` takes an optional fourth argument, `{ actorUserId, tenantSlug, orgSlug }`, for a change that is not the signed-in person's, such as a scheduled job's (`SCHEDULER_AUDIT_ACTOR`). `@sssb/kit/demo-static/contracts` exports `DemoJob`, the row of `world.jobs`. The guide's `jobs` topic and `/sssb:new-job` show how.

**Now deletable.** An effect or a timer of the demo's own that watches `world.jobs` for a job to complete.
