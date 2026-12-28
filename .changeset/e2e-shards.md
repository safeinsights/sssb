---
'@sssb/tools': patch
'@sssb/kit': patch
---

### The reusable workflow can split an app's browser tests over several runners

**Kind.** scaffold

**Action.** optional

**What changed.** SSSB's reusable workflow (`.github/workflows/app-checks.yml`) takes `e2e-shards` (1 to 8, default 1),
which splits each app's browser tests over that many runners with Playwright's `--shard`, each with a server and a world
of its own, in jobs named `e2e (<app>-<i>-of-<n>)`. An app's `package.json` can set its own number,
`"sssb": { "e2eShards": <n> }`. A project named `destructive` stays one job, found by its name written literally in the
config. A shard left with no test to run, or with tests declared skipped alone, fails, and so does a committed `.only`. Behind it, `sssb ci matrix` takes
`--e2e-shards <n>` and `sssb ci e2e` takes `--shard <i>/<n>`. At 1, with no app setting a number of its own, the jobs
and their names are unchanged. The app guide names the input.

**To adopt.** Set `e2e-shards` where you call the workflow, and `sssb / all-checks` stays the one check to require. A job
renamed by the split, such as `e2e (web)` to `e2e (web-1-of-4)`, must not be required by name. The shards run
`playwright test` themselves rather than your `test:e2e` script. So in an app with no `destructive` project, a script of
several commands, or one that runs a config of its own, fails when split. A project that another depends on runs whole
in every shard that needs it (`docs/adopting-reference.md` in SSSB's repository).

**Now deletable.** A workflow of your own that runs a large browser suite over several runners beside SSSB's.
