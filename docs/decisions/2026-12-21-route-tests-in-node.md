# Route tests get a Vitest project of their own, in Node

2026-12-21 · `fix/route-tests-node-environment` · safeinsights/sssb#1161

happy-dom drops the `sec-*` request headers (and `cookie` and `origin`), so a route test that sent `sec-fetch-site:
cross-site` and expected the guard's 403 got a 200. Decisions:

- **A second project per app, not a setting.** Vitest 4 chooses an environment per project or per file (a pragma it
  reads from the file's source); `environmentMatchGlobs` is gone. So `workspaceAppProjects` makes `<app>-routes`, in
  Node, for the app's route tests, and leaves them out of `<app>`. `appTestProjects` returns the pair; `appTestProject`
  is still the one happy-dom project that runs everything.
- **What counts as a route test:** every test under `src/app/api`, and a `route.test.ts(x)` beside a route file anywhere
  else under `src/app`. None of them needs a DOM: no test under either app's `src/app/api` uses `document`, `window`,
  Testing Library, a render call, web storage or `navigator` (a search for them, once the pragmas' own comments were
  gone), and all 355 of those tests pass in Node. The pages' and layouts' tests under `src/app/[locale]` stay in
  happy-dom, and the kit's fixture routes have no tests of their own.
- **The contract run opts out.** The generated `vitest.contract.config.ts` narrows every project to `tests/contract`,
  which would run each file once under `<app>` and once under `<app>-routes` (listed with a scratch config before the
  change was made). `workspaceAppProjects({ routeProjects: false })` gives it the one project. An adopter's existing
  config needs that argument, so the changeset is `minor` with Action required.
- **`--project <app>` no longer selects a route test.** `--project <app> --project <app>-routes` selects both,
  as the guide's tests topic says (the glob `'<app>*'` also matches an app whose name starts with it, `web-admin` for `web`). A path argument selects across projects.
- **The pragmas go** from the seven route tests that carried one (three in the starter, four in the showcase), with the
  comments that explained them. The pin is the starter's `respond.test.ts` without one (its cross-site cases failed
  under happy-dom before the change: with the seven pragmas stripped, 8 tests failed in three files), and
  `tests/tooling/tools-vitest-routes.test.ts`, which runs a real `vitest run` on a scratch workspace.
