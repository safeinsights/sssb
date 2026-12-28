---
'@sssb/kit': patch
---

### The Data API ends a transaction that was left open

**Kind.** none

**Action.** none

**What changed.** On the RDS Data API transport, a `withTenant` inside another whose error escapes, or a `trx` used after its transaction ended, left the outer transaction open, holding its row locks until the Data API ended it after three idle minutes. It is now rolled back at once, with a warning in the server's log. No other query ever ran in it: each has a connection of its own there. An ordinary transaction makes the same calls as before.
