# The fake-adapters warning is said once a build, by the Next preset

2026-12-28, branch `docs/agent-trial-gaps`, safeinsights/sssb#1272.

A production build that serves fake adapters (`DEMO_MODE=1`, `E2E_BUILD=1`) must say so: a copy of it running as a real
deployment is passwordless. The registry said it wherever it loaded, which `next build` does in each of its workers: 14
times in one build of the starter (13 collecting page data, one generating static pages, measured 2026-12-28), and 17 in
one green `pnpm verify` of a generated workspace (the agent trial reported in safeinsights/sssb#1272, 2026-12-27).

The workers cannot agree among themselves: each is a process of its own, and nothing one sets reaches a sibling. The one
place every worker descends from is the build's main process, which loads the app's Next config first. So `withSssb`
says it there, and sets `SSSB_FAKE_ADAPTERS_SAID` to its own process id for the workers to inherit. The registry stays
quiet only in a production build (`NEXT_PHASE`) and only where that id is its parent's.

The rule it keeps: **nothing silences a warning that was not printed.** An app whose config does not go through
`withSssb`, or a Next that starts its build another way (the preset looks for `next build` in `process.argv`), sets no
mark, and the build repeats the warning as before. A mark left in the environment (an image, an env file, an outer
build) names no parent of a worker, so it silences nothing. A server says it for itself, once per process
(`processState`).

Rejected: a mark that only says "printed" (the first version: an inherited one would silence a whole build, which the
branch's review found); a marker file under `.next` (the registry would write to disk, and a stale file would silence a
later build); printing from one chosen worker (no worker is sure to load the registry).

The two copies of the text are in two packages that may not import each other (`@sssb/tools` takes no `@sssb/kit`); a
test holds them equal.
