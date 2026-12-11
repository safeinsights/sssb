---
'@sssb/tools': minor
---

### CI's e2e runs every Playwright project of an app that has a destructive one

**Kind.** seam

**Action.** required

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

**To adopt.** Nothing, if your app has no Playwright project named `destructive`. If it has one, CI's e2e can turn
red on this release where it was green:

- every project a bare `pnpm exec playwright test` runs, other than `destructive`, now runs in the first shard, so make
  each one pass (or mark one CI should skip `default: false`);
- a `destructive` project that declares a `teardown`: run that clean-up at the end of the destructive specs instead,
  and drop the `teardown`;
- a project that depends on `destructive`, or whose name matches it case-insensitively or through a `*`: remove the
  dependency, or rename the project;
- a project with no `name`: give it one.

After installing this release, `pnpm exec sssb ci e2e --project '!destructive'`, run in the app's directory, refuses,
naming the cause, on the first of the last three it finds, before it starts any test; with none, it runs the shard,
where a project of the first kind shows up as a failing test.
