---
'@sssb/kit': patch
---

### A framework migration records how long an erasure has waited for the replay

**Kind.** migration

**Action.** none

**What changed.** Framework migration `0030_personal_data_replay_wait` adds a nullable column, `replay_waiting_since`,
to `personal_data_requests`: when a run first left an erasure to the replay after a backup restore. It names no person,
and the table's grants cover it. It runs with the other framework migrations; nothing reads it but the erasure's run.
