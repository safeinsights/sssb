---
'@sssb/eslint-plugin': minor
---

### The fences hold for what src/ loads from beside it

**Kind.** seam

**Action.** optional

**What changed.** The app's fences (the raw db handle, `process.env`, the request's own origin, vendor SDKs and SSSB's
real adapters) hold only in `src/` and `config/`. Before this, a module beside them could do what they forbid and hand
the result to a route, with lint and `sssb check-fences` green. A new rule in the app preset, `sssb/no-unfenced-import`,
stops a module in `src/` or `config/` from loading code no fence lints:

- code of the app from outside those two directories: a `lib/` beside `src/`, a file under `infra/` or `tests/`, a
  script, a root tool config;
- code reached by a path beside the app (a workspace-root `shared/`);
- a test, a story or an instrumentation hook under `src/`, which the fences exempt;
- a module chosen when the code runs: `import(name)`, a template with a dynamic part, `require.context(…)`,
  `import.meta.glob(…)`. A template or glob of data files (``import(`../../messages/${locale}.json`)``) still passes.

It reads imports, re-exports, `import()`, `require()` and `createRequire(…)(…)`. It folds what a bundler folds (`+` and
templates of strings, a `const`), and follows the app's own aliases through its tsconfig (`paths`, `baseUrl`) and
package.json `imports`. Type-only imports, data files (`.json`, stylesheets, images, video) and packages are left alone,
and so are the imports of `*.test.ts(x)` files and stories themselves. `sssb/no-raw-db-handle` and
`sssb/no-raw-request-origin` now hold in `config/` too, as `sssb/no-process-env` already did.

**To adopt.** Nothing, if your app's `src/` and `config/` import only each other and packages, by specifiers written
out. Your lint fails on this release where one loads code from beside them: move that code under `src/` (or
`config/`), where the fences see it. A helper that a test imports from `tests/` stays where it is.
