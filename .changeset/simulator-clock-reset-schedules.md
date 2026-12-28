---
'@sssb/kit': patch
---

### Resetting the Simulator's clock brings the schedules back

**Kind.** none

**Action.** none

**What changed.** An advance moves each schedule's next run ahead with the world, and a reset left it there, so a later
advance could stop short of it and run nothing. A reset now pulls each schedule back to its next slot, on the server and
in the static demo.
