---
'@sssb/kit': patch
---

### The Data API emulator reads an array with explicit bounds

**Kind.** none

**Action.** none

**What changed.** The RDS Data API emulator behind `@sssb/kit/testing/contract` read an array whose bounds do not start at 1 (`[0:1]={5,6}`) as a wrong value in a transaction. It now reads it as `pg` does.
