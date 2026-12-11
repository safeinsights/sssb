---
'@sssb/kit': patch
---

### A remounted demo shell no longer runs a tour twice

**Kind.** none

**Action.** none

**What changed.** When `DemoShell` (or anything that calls the tour hook) remounted during a tour, the old mount kept
driving the cursor beside the new one. Now one tour engine drives the page: the newest mount resumes the step, and the
old one stops.
