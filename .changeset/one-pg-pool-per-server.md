---
'@sssb/kit': patch
---

### One connection pool per server under `DATABASE_TRANSPORT=pg`

**Kind.** none

**Action.** none

**What changed.** A server on the `pg` transport opened two connection pools of five, one for pages and one for route handlers, so it could hold ten connections and paid the first connection's handshake twice. It now has one pool of five, which both use. If you sized your database's `max_connections` for ten per server, five is now the most; a server that answers many requests at once may see some wait for a connection where they did not. Under `next dev`, a hot reload no longer opens a further pool. A connection released with its transaction still open (a `withTenant` inside another whose error escapes, or a `trx` used after its transaction ended) is now closed, with a warning in the server's log, instead of handed to the next query. The RDS Data API transport has no pool and is unchanged.
