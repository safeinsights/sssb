---
'@sssb/kit': minor
'@sssb/create': minor
---

### Test helpers for a notification's fan-out and a person's erasure

**Kind.** none

**Action.** none

**What changed.** `@sssb/kit/testing` has two new helpers for an app's own tests, over the simulated database. `runFanOut({ db }, ({ deps, notify }) => …)` runs the code that notifies through SSSB's real fan-out and answers the bell's rows, the mail and the SMS it made; a channel that fails, which a server only logs, fails the test with the channel and the cause. `erasePerson(db, tenantId, person)` runs a whole erasure over your inventory and its hooks, for `expectPersonErased` to check, which now takes the database port as well as the owner's handle. Neither needs a Next request or a stand-in for `server-only`, and `@sssb/kit/server-lib/notify` now loads in a test without one. The guide's `notifications`, `personal-data` and `tests-and-dev-loop` topics show each.

**Now deletable.** A test's own copy of the request-and-run loop that erases a person; a `vi.mock` of `@sssb/kit/server-lib/defer` or `next-intl/server` whose only purpose was to let a test's email be seen.
