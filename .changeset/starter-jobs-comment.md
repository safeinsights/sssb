---
'@sssb/create': patch
---

### The starter's `jobs` parameter points at the guide's rule on long jobs

**Kind.** scaffold

**Action.** optional

**What changed.** The comment on `ports.jobs` in `config/params.ts` now says that under the in-process runner a job a
schedule or a retry starts runs inside the scheduled tick, and points at the app guide's job rules.

**To adopt.** Optionally copy the comment into your app's `config/params.ts`. Nothing else changes.

**Now deletable.** Nothing.
