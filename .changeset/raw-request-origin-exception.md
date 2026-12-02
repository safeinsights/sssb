---
'@sssb/eslint-plugin': minor
'@sssb/kit': minor
---

### A named exception for `sssb/no-raw-request-origin`

**Kind.** seam

**Action.** optional

**What changed.** `sssb/no-raw-request-origin` now takes entries in the app's `lint-exceptions.mjs`, beside
`sssb/no-raw-db-handle`: `{ file, reason }`, one existing file under `src`, never a glob or a directory. For this rule
the file may only be the app's proxy (`src/proxy.*`, or `src/middleware.*`); any other file, a route handler or a helper
one could import included, is refused when the lint config loads. An empty or `.` segment in an entry's path (`src//app`)
is refused for both rules. `sssb check-fences` lints the named file
and a sibling beside it, as it does for the raw-handle entries. The app guide's rule text and the adopting reference say
so.

**To adopt.** Only an app whose proxy must read the raw `Host` header needs this, a dev proxy that routes
`<name>.localhost` page hosts under `pnpm dev`, say, where `publicOrigin` cannot stand in because it answers with the
app's own origin. Add it to `lint-exceptions.mjs`, then run `pnpm exec sssb check-fences`:

```js
export default {
    'sssb/no-raw-request-origin': [
        { file: 'src/proxy.ts', reason: 'routes <name>.localhost page hosts under pnpm dev by the Host header' },
    ],
}
```

The entry takes the whole rule off for that file, so the file should build no URL a visitor follows. Rerun
`pnpm exec sssb guide` to refresh the stamped guide.

**Now deletable.** An `eslint-disable` comment for `sssb/no-raw-request-origin` over a `Host` read, which
`sssb check-fences` reports.
