# The fake-adapters warning is said once a build, by the Next preset

2026-12-28, branch `docs/agent-trial-gaps`, safeinsights/sssb#1272.

A production build that serves fake adapters (`DEMO_MODE=1`, `E2E_BUILD=1`) must say so: a copy of it running as a real
deployment is passwordless. The registry said it wherever it loaded, which `next build` does in each of its workers: 14
times in one build of the starter (13 collecting page data, one generating static pages, measured 2026-12-28), and 17 in
one green `pnpm verify` of a generated workspace.

The workers cannot agree among themselves: each is a process of its own, and nothing one sets reaches a sibling. The one
place every worker descends from is the build's main process, which loads the app's Next config first. So `withSssb`
says it there, and sets `SSSB_FAKE_ADAPTERS_SAID` for the workers to inherit. The registry stays quiet only when both
that mark is set and `NEXT_PHASE` is the production build's.

The rule it keeps: **nothing silences a warning that was not printed.** An app whose config does not go through
`withSssb`, or a Next that starts its build another way (the preset looks for `next build` in `process.argv`), sets no
mark, and the build repeats the warning as before. A server has no `NEXT_PHASE` of a build, so it says it for itself,
once per process (`processState`), whatever its environment holds.

Rejected: a marker file under `.next` (the registry would write to disk, and a stale file would silence a later build);
printing only from the first worker (`JEST_WORKER_ID` restarts in each pool, and no worker is sure to load the registry).

The two copies of the text are in two packages that may not import each other (`@sssb/tools` takes no `@sssb/kit`); a
test holds them equal.
