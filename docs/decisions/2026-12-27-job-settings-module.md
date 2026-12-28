# The jobs seam's settings live in a module that loads no handler

2026-12-27, branch `fix/generated-job-settings`, safeinsights/sssb#1267.

- **Each app's `jobs.ts` re-exports `./job-settings`** (`export *`), which declares `serviceManagedOrgSlugs` and is where
  `teamSchedules`, `jobNotify` and `jobRetry` go. The framework still reads them all from `@sssb/app-config/jobs`, so no
  seam specifier or published export changes, no check judges differently, and an app without the file is unaffected.
- **It imports types and modules of plain values**, not types alone: the showcase's list of service-managed orgs names
  `analyzerOrgSlug` from `./actors`, which imports nothing.
- **An existing app moves the code by its changeset entry.** The `org-id-sources` check was not loosened: whether it
  should pass an empty `readonly` array is safeinsights/sssb#974's question.
- **The starter declares no empty maps** and its static demo passes none: it has no job kinds. The module's comment names
  the three exports, and the jobs topic says where the demo imports them from.
