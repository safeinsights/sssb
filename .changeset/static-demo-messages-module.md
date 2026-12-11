---
'@sssb/create': patch
---

### The static demo's catalog is a module with a test

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's static demo builds its catalog in `src/demo-static/messages.ts` with
`composeMessages`, and `src/demo-static/messages.test.ts` proves that every message of the app's catalog, an override
of a framework message included, is what the demo serves.

**To adopt.** Move the `MESSAGES` constant out of `src/demo-static/main.tsx` into `src/demo-static/messages.ts`,
written as `composeMessages({ framework: enFramework, app: enApp })` for each locale, import it in `main.tsx`, and copy
the test from a newly generated app.
