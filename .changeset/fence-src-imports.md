---
'@sssb/eslint-plugin': minor
---

### The fences hold for what src/ imports from beside it

**Kind.** seam

**Action.** optional

**What changed.** A new rule in the app preset, `sssb/no-unfenced-import`, stops a module in `src/` or `config/` from
loading code no fence lints:

- code of the app from outside those two directories: a `lib/` beside `src/`, a file under `infra/` or `tests/`, a
  script, a root tool config;
- code reached by a path beside the app (a workspace-root `shared/`);
- a test or a story file under `src/`, which the fences exempt.

It reads imports, re-exports, `import()`, `require()`, `createRequire(…)(…)`, `require.context(…)` and
`import.meta.glob(…)`, and the app's own aliases through its tsconfig (`paths`, `baseUrl`) and package.json `imports`. The app's
fences hold only in `src/` and `config/`. Before this, a module beside them could read `process.env`, take the raw db
handle, read the request's own origin, or import a vendor SDK from a carve-out, and hand the result to a route with
lint and `sssb check-fences` green. Type-only imports, data files (`.json`, stylesheets, images, video) and packages are
left alone, and so are the imports of `*.test.ts(x)` files and stories themselves. `sssb/no-raw-db-handle` and `sssb/no-raw-request-origin` now hold in
`config/` too, as `sssb/no-process-env` already did.

**To adopt.** Nothing, if your app's `src/` and `config/` import only each other and packages. Your lint fails on this
release where one imports code from beside them. Move that code under `src/` (or `config/`), where the fences see it.
A helper that a test imports from `tests/` stays where it is.
