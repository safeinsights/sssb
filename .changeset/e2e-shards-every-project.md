---
'@sssb/tools': patch
---

### CI's e2e runs every Playwright project of an app that has a destructive one

**Kind.** none

**Action.** none

**What changed.** In the reusable workflow's e2e job, an app whose Playwright config declares a `destructive` project
is split into two shards. The first ran the `chromium` project alone, so any other project the config declared never
ran on CI, and nothing said so. The first shard now runs every project but `destructive`: `sssb ci e2e --project
'!destructive'` reads the project names from Playwright (`playwright test --list`) when the shard runs. It fails,
naming the problem, when the config has no `destructive` project, has nothing else to run, or has a project with no
name. An app without a `destructive` project is unchanged: its one shard runs its `test:e2e`. A project that never ran
before now runs, and fails the shard if it fails.
