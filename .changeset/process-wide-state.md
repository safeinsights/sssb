---
'@sssb/kit': patch
---

### A server keeps SSSB's caches and once-per-process notices once, not once for pages and once for routes

**Kind.** none

**Action.** none

**What changed.** Next's bundler (Turbopack) loads the framework once for pages and once for route handlers in one server
process, so each copy had caches and notices of its own. The sign-in recorder, the people directory, the auth
port's record of refused bindings, the refused-token recorder and every once-per-process notice of a deployment (Clerk's reverification
line among them) now keep one memory for the process: the first page after the first API request writes no sign-in or
sighting again, a refused binding is recorded once, and each notice is logged once. What `authorize` checks an
org id against is still each copy's own. In a Vitest file, `vi.resetModules()` no longer makes one of these notices or
memories start afresh; a test file of its own does, under Vitest's default isolation.
