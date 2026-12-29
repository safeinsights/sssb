---
'@sssb/kit': minor
---

### A held job that makes no file is reported completed, not failed

**Kind.** seam

**Action.** required

**What changed.** With the `jobs-held` flag on, the Simulator's actors ran a job's handler and reported the job failed when it returned no `resultKey`, though a job that only changes records makes no file and the in-process runner completes it. `produceJobArtifact` (`@sssb/kit/adapters/fake/jobs`) now answers `{}` for it, so `resultKey` is optional in its type, and its actor reports the job completed with no `resultKey`.

**To adopt.** Only if your own code calls `produceJobArtifact`, as an actor of your own might: its `resultKey` may now be absent, so code that passes it on as a string stops compiling. Report the job completed without one.
