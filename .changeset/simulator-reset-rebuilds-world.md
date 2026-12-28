---
'@sssb/kit': patch
---

### A Simulator reset answers with the new world ready, and holds the requests around it

**Kind.** none

**Action.** none

**What changed.** A Simulator world reset, a snapshot's save and its restore now open, migrate and seed the new world
before they answer, so the request after one no longer pays that work. Paid on the server's main thread, it could leave
a keep-alive connection's next request reset (`ECONNRESET`). The simulated database also holds a query asked for while
one of them runs, through `getDb()` or `withTenant`, and then runs it on the new world. A request that straddled a
reset could otherwise query a world whose tables did not exist yet and answer 500 (`42P01`). A service token minted
across a reset (`mintServiceToken`) names the new world's team. In a test, `closeFakeDb()`
(`@sssb/kit/adapters/fake/db`) now also retires every handle `getDb()` handed out before it: a query on one is refused
with an error that says so, where it used to reach the closed database, and `getDb()` hands out a new one. The reset's
own request now takes the time the next one used to (about 0.7 s where measured), so a spec that gives it a short timeout
may need a longer one. `appSeedRows` must use the `db` it is handed, as it is asked to: a query of its own through
`getDb()` now waits for the world it is seeding, forever. Nothing changes in a deployment: its database has no reset.

**Now deletable.** In your e2e specs, a `connection: close` header on a Simulator reset, a retry around the first
request after one, or a wait after a reset before the next database call, where it is there only for these.
