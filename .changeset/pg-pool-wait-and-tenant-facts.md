---
'@sssb/kit': patch
---

### On `pg`, a request no longer waits for ever for a database connection

**Kind.** none

**Action.** none

**What changed.** On the `pg` transport, a call that has waited 18 seconds for a connection, in which none of the
server's five was given back, is refused with `DatabaseUnavailableError` (reason `timed-out`), which `withPortErrors`
answers with a 503 and `Retry-After`. The server's log names the likely cause: a `withTenant` inside another. Before,
five such requests at once stopped the server for good, and nothing said why. A slow first connection to a waking
database, and a long queue that keeps moving, are waited for as before. The server also warns when the installed `pg` has
no `getTransactionStatus`, without which a connection whose transaction was left open is not closed. Separately, once a
lookup finds no tenant for a slug, `authorize` refuses an org id it had read under that slug.
