---
'@sssb/kit': patch
---

### A held job that makes no file is reported completed, not failed

**Kind.** none

**Action.** none

**What changed.** With the `jobs-held` flag on, the Simulator's actors ran a job's handler and reported the job failed when it returned no `resultKey`, though a job that only changes records makes no file and the in-process runner completes it. `produceJobArtifact` (`@sssb/kit/adapters/fake/jobs`) now answers `{}` for it, so `resultKey` is optional in its type, and its actor reports the job completed with no `resultKey`.
