---
'@sssb/kit': patch
---

### On `pg`, a connection left in an open transaction no longer goes to another request

**Kind.** none

**Action.** none

**What changed.** Only code the guide forbids could meet this: a `withTenant` inside another whose error escapes, or a `trx` used after its transaction ended. The first request's connection went back to the pool with its transaction still open, so **the next query on it, another request's, could run in the first one's tenant and as `app_user`**, and the next commit could save work the first caller had been told failed. Such a connection is now closed and its work rolled back. Once you have upgraded, watch your server's log for `a connection came back with its transaction still open`: each such line is one of those two mistakes in your app, to fix.
