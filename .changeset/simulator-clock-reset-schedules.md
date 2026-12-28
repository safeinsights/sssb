---
'@sssb/kit': patch
---

### Resetting the Simulator's clock brings the schedules back

**Kind.** none

**Action.** none

**What changed.** An advance moves the next run of each schedule it fires ahead with the world, and a reset left it
there, so a later advance could stop short of it and run nothing. A reset now pulls each such schedule back to its next
slot, on the server and in the static demo.
