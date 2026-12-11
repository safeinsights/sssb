---
'@sssb/eslint-plugin': minor
---

### The fences hold for what src/ imports from beside it

**Kind.** seam

**Action.** optional

**What changed.** A new rule in the app preset, `sssb/no-unfenced-import`, stops a module in `src/` or `config/` from
importing code of the app from outside those two directories. That covers a `lib/` beside `src/`, a file under `infra/`
or `tests/`, a script, and a root tool config, whether by an import, a re-export, `import()` or `require()`. The app's
fences hold only in `src/` and `config/`. Before this, a module beside them could read `process.env`, take the raw db
handle, read the request's own origin, or import a vendor SDK from a carve-out, and hand the result to a route with
lint and `sssb check-fences` green. Type-only imports, data files (`.json`, stylesheets, images) and installed packages
are left alone, and so are tests and stories. `sssb/no-raw-db-handle` and `sssb/no-raw-request-origin` now hold in
`config/` too, as `sssb/no-process-env` already did.

**To adopt.** Nothing, if your app's `src/` and `config/` import only each other and packages. Your lint fails on this
release where one imports code from beside them. Move that code under `src/` (or `config/`), where the fences see it.
A helper that a test imports from `tests/` stays where it is.
