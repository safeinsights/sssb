---
'@sssb/kit': patch
---

### A finished `trx` used again no longer leaves the simulated database in its transaction

**Kind.** none

**Action.** none

**What changed.** In the simulated database (`pnpm dev`, the unit and e2e tests, a hosted demo), a `withTenant` whose work used a `trx` after
its own transaction had ended failed, as it should, but left its transaction open. The next query, whoever made it, then ran
inside it: as `app_user`, in that tenant. The transaction is now rolled back first, with a warning in the server's log
that says what to look for, as in a deployment. No deployment was affected.
