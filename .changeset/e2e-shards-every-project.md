---
'@sssb/tools': patch
---

### CI's e2e runs every Playwright project of an app that has a destructive one

**Kind.** none

**Action.** none

**What changed.** In the reusable workflow's e2e job, an app whose Playwright config declares a `destructive` project
is split into two shards. The first ran the `chromium` project alone, so any other project the config declared never
ran on CI, and nothing said so. The first shard now runs every project a bare `playwright test` runs (a
`default: false` project stays out, as it does in an app that does not split), except `destructive` and the teardowns
of the projects it runs, which run after their own project as they always do. `sssb ci e2e
--project '!destructive'` reads them from Playwright's own listing when the shard runs. It refuses to run, naming the
cause, when:

- the config has no `destructive` project;
- nothing else would run;
- a project has no name;
- the `destructive` project declares a teardown, which neither shard could run after it;
- those projects would also reach `destructive`'s tests, through a dependency on it or a name Playwright matches to
  it (case-insensitively, or by a `*`). That would race the destructive shard.

An app without a `destructive` project is unchanged: its one shard runs its `test:e2e`. A project that never ran before
now runs, and fails the shard if it fails.
