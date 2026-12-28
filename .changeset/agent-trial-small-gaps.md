---
'@sssb/kit': patch
'@sssb/tools': patch
'@sssb/create': patch
---

### Small fixes to the build warning, `remove-items`, `doctor`, the guide and the plugin's commands

**Kind.** none

**Action.** none

**What changed.**

- A `next build` with `DEMO_MODE=1` or `E2E_BUILD=1` says once that it serves fake adapters, where it said so in every
  build worker (14 times in one build of the starter), and a server says it once, where pages and route handlers could
  each say it. For the build to say it once, the app's Next config goes through
  `withSssb`; without it, the build repeats it as before.
- `sssb remove-items`, with `--drop-migrations`, names the app's `.data` from the workspace root, and with or without it the paragraph of the workspace's `README.md`
  that still describes the Items list.
- `sssb doctor`'s port-slot line says the port this checkout and shell use, and why: `<SLOT>_PORT`, a linked worktree's
  derived port, or the slot's default. It also says when two slots share a port there. `@sssb/tools/ports` exports what
  it reads, `describePort`.
- The app guide says that no line of a commit message is over 100 characters, that a paged table needs an index on what
  the page reads, how a rule for a team's admins and staff is written (`manage`, with `canManageOrg`), and that a
  write refused in read-only tenant work has the code `25006`. `canManageOrg` has its sentence in the API index. The data topic says
  a tenant table takes `FORCE` as well as `ENABLE ROW LEVEL SECURITY`, and why, and prints the whole migration; the
  jobs topic's sweep says on its line that `ctx.app` needs an `appContext`.
- `/sssb:new-route` covers a one-record page, `/sssb:new-slice` asks for the static demo's twin of every screen, and
  `/sssb:upgrade` reads the guide's diff without the files where only the stamp moved.
- About 0.40.0's "Route tests run in Node": a `// @vitest-environment node` line on a test that is not a route test
  (`src/proxy.test.ts`) stays: only route tests moved. The names that collide are an app `web`'s and an app `web-routes`'s; one is renamed through
  `options`, a function of the app's directory:
  `workspaceAppProjects({ root, options: (appDir) => (appDir.endsWith('web-routes') ? { name: 'web-routes-app' } : {}) })`.
  To check that 0.40.0's move of route tests took, run `pnpm exec sssb doctor`: it lists the contract runner under one project (`<app>`)
  and the conformance suite under two (`<app>-routes`, `<app>`).
