---
'@sssb/kit': patch
---

### A jobs route that checks its kind with `isJobKind` alone lets a person start every kind

**Kind.** seam

**Action.** optional

**What changed.** Nothing in SSSB's packages. SSSB's reference app had such a route, and the guide now warns of it: any
member who may start a job could start every registered kind, one meant only for a schedule included.

**To adopt.** If a route of yours takes a job's kind from its request, list the kinds a person may start and refuse the
rest with a 400, before you register a kind only a schedule should run.
