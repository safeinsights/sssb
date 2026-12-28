---
'@sssb/kit': patch
---

### On `pg`, a request no longer waits for ever for a database connection

**Kind.** none

**Action.** none

**What changed.** On the `pg` transport, a call that has waited 18 seconds while all five of the server's connections were
in use is refused with `DatabaseUnavailableError` (reason `throttled`), which `withPortErrors` answers with a 503 and
`Retry-After`, and the server's log names the likely cause: a `withTenant` inside another. Before, five such requests at
once stopped the server for good, and nothing said why. A slow first connection to a waking database is waited for as
before. The server also warns when the installed `pg` has no `getTransactionStatus`, without which a connection whose
transaction was left open is not closed. Separately, once a lookup finds no tenant for a slug, `authorize` refuses an org
id it had read under that slug.
