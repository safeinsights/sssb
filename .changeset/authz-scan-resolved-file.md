---
'@sssb/kit': minor
---

### The authorization check knows `authorize` by the file it resolves to

**Kind.** seam

**Action.** required

**What changed.** The conformance suite's `authz-mutations` check counts SSSB's `authorize`, `auth` and
`requirePersonCaller` only where an import lands on the file `@sssb/kit` resolves to from the app's directory, through
the app's installed `@sssb/kit`. How the import is spelled no longer counts. A tsconfig `paths` entry that sends
`@sssb/kit/authz/authorize` (or `@sssb/kit/*`) to a file of the app's own no longer passes the check, which says so in
one line, as it does for an app that cannot resolve `@sssb/kit` at all. A relative import of the installed kit's own
file counts, which it did not before.

**To adopt.** Nothing, if your app imports `authorize` as `@sssb/kit/authz/authorize` and has `@sssb/kit` installed.
Your suite fails on this release only in these cases:

- A tsconfig `paths` entry sends `@sssb/kit/*`, or one module of it, to a copy of your own. Remove the entry, or point
  it at the installed package's own files.
- Your app's own `package.json` is named `@sssb/kit`, or its `node_modules/@sssb/kit` links back to the app. Give the
  app a name of its own and install `@sssb/kit` beside it.
