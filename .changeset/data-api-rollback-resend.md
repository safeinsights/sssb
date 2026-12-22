---
'@sssb/kit': patch
---

### A throttled Data API rollback is sent again, so its transaction no longer holds its locks for three minutes

**Kind.** none

**Action.** none

**What changed.** Under the RDS Data API driver, a rollback answered with a throttle is now sent again, within the
call's resume budget (18 seconds unless `DATABASE_RESUME_BUDGET_MS` sets another; the migrator's is two minutes), once the database answers
a probe.
Before, it was never sent again, and the transaction stayed open, holding the rows it had locked (a job or delivery
claim's `FOR UPDATE` rows) or the migration lock, until the Data API ended it after three idle minutes. The error that
made the transaction roll back is still the one thrown. A request whose rollback keeps being throttled now waits up to
the budget before it answers. A commit is still never sent again, and a rollback that fails any other way is still not.
