---
'@sssb/kit': patch
---

### One connection pool per server under `DATABASE_TRANSPORT=pg`

**Kind.** none

**Action.** none

**What changed.** A server on the `pg` transport opened two connection pools of five, one for pages and one for route handlers, so it could hold ten connections and paid the first connection's handshake twice. It now has one pool of five, which both use. If you sized your database's `max_connections` for ten per server, five is now the most; a server that answers many requests at once may see some wait for a connection where they did not. Under `next dev`, a hot reload no longer opens a further pool. The RDS Data API transport has no pool and is unchanged.

It also closes a leak between requests on `pg`, which only code that breaks the guide's nesting rule could meet: a `withTenant` inside another whose error escapes, or a `trx` used after its transaction ended. The first request's connection went back to the pool with its transaction still open, so **the next query on it, another request's, could run in the first one's tenant and as `app_user`**, and the next commit could save work the first caller had been told failed. Such a connection is now closed, its work rolled back, and a warning in the server's log says what to look for (`a connection came back with its transaction still open`). If your app nests `withTenant`, fix that whatever this release does.
