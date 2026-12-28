---
'@sssb/kit': patch
'@sssb/create': patch
---

### The jobs seam's settings have a module of their own

**Kind.** scaffold

**Action.** optional

**What changed.** A generated app now has `src/app-config/job-settings.ts`, which holds `serviceManagedOrgSlugs` (and is where `teamSchedules`, `jobNotify` and `jobRetry` go), and `jobs.ts` re-exports it. Declared in `jobs.ts`, which loads every handler, the empty `serviceManagedOrgSlugs` failed the conformance suite's `org-id-sources` check once a handler called a kit lookup, and a static demo that imported a map from there bundled the handlers and the db modules they load.

**To adopt.** An existing app moves the same code, per app:

1. Create `src/app-config/job-settings.ts`. Move `serviceManagedOrgSlugs` into it, with `teamSchedules`, `jobNotify` and `jobRetry` where the app has them. Import types with `import type` (`import type { AppJobKind } from './jobs'` included) and otherwise only modules of plain values: never a handler or a db module.
2. In `src/app-config/jobs.ts`, add `export * from './job-settings'` and leave none of those exports declared there too (a local one silently wins over the re-exported one).
3. In `src/demo-static/`, import the maps from `job-settings`, not from `jobs`.
4. Remove an `orgIdSources` entry you added only to excuse one of those constants.
