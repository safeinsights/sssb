---
'@sssb/tools': minor
'@sssb/create': minor
---

### Route tests run in Node

**Kind.** seam

**Action.** required

**What changed.** happy-dom drops the `sec-*` request headers, so a route test that sent `sec-fetch-site: cross-site`
and expected the cross-site guard's 403 got a 200, with nothing to say why. `workspaceAppProjects` now makes a second
project for each app, `<app>-routes`, in Node, for its route tests (every test under `src/app/api`, and any `route.test.ts`
or `route.test.tsx` elsewhere under `src/app`), and the app's own project leaves them out. A page's or a layout's test is still happy-dom's. The
starter's route tests lose their `// @vitest-environment node` line, and `appTestProjects` returns an app's pair.

**To adopt.** In `vitest.contract.config.ts`, pass `routeProjects: false`:
`workspaceAppProjects({ root: at('.'), routeProjects: false })`. That config narrows every project to
`tests/contract`, so without it each contract file runs twice, under `<app>` and `<app>-routes`. Select an app's tests
by project with `vitest run --project <app> --project <app>-routes`: `--project <app>` alone no longer runs its route
tests. A route test of yours with a `// @vitest-environment node` line can lose it, and one that needs a DOM takes
`// @vitest-environment happy-dom`. Two apps whose project names would collide (an app `web` beside one named `web-routes`) now make the
config throw, naming both: rename one, or name its project in `options`.

**Now deletable.** The `// @vitest-environment node` line, and its comment about happy-dom, at the top of a test under
`src/app/api` or a `route.test.ts`.
