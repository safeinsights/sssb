# A Data API transaction left open is rolled back at release

2026-12-28 · `fix/data-api-open-transaction` · safeinsights/sssb#1304

`docs/decisions/2026-12-28-one-pg-pool-per-server.md` found that Kysely releases a connection with its transaction open
when the work throws another transaction's `AbortedTransactionError` or `CommittedTransactionError`, and closes such a
connection on `pg`. The RDS Data API transport had the same gap with a smaller cost: each acquire makes a connection
object of its own, so no other query ran in the transaction, but it kept its row locks until the Data API ended it after
three idle minutes.

## The decision

`releaseConnection` (`packages/kit/src/adapters/real/rds-data-dialect.ts`) rolls back a connection that still has a
transaction's id, and warns as the `pg` transport does (`packages/kit/src/adapters/real/open-transaction.ts`).

- **The id is the test.** An answered commit clears it, and so does every rollback before it is sent, failed or not. A
  commit that got no answer keeps it, and Kysely's own rollback clears it before the release. So an ordinary transaction
  gains no call, and nothing is rolled back twice. Read-only work never has one.
- **It never throws.** Kysely releases in a `finally`, where an error would replace the work's own. A rollback that fails
  is in the warning, and is not tried again beyond what any rollback is: a throttled one is sent again within the
  call's budget, and the caller waits for that, as after any other failure of the work.
- **Not known: what AWS answers when a statement of the transaction is still running.** An ordinary rollback waits for it;
  this one does not, since Kysely has let go by then. The emulator queues the two. If AWS refuses, the transaction waits
  out its three idle minutes, as it did before, and the warning says the rollback failed.

## What holds it

`rds-data.contract.test.ts` through the emulator, on both errors: every transaction begun is ended, once, the outer one
last, and its row is not there. `rds-data-resume.test.ts`, offline: the calls of a failed rollback, a failed commit and an
answered one, and the work's error kept through a rollback that fails at release. Each transport's guard is a drill
(`pg-open-transaction-closed`, `data-api-open-transaction-ended`). The `pg` test now also covers a transaction in its failed
state and one with a statement running.

## Left

- The simulated database has the gap too, by a finished `trx` alone: safeinsights/sssb#1309.
- The kit's peer range admits Kysely releases that can send a waiting query after its transaction's rollback, which
  neither guard sees: safeinsights/sssb#1311 (settled the same day, `docs/decisions/2026-12-28-kysely-peer-floor.md`). What both guards rest on was read in 0.29.10, the release SSSB locks.

**Since then (2026-12-29):** the simulated database's gap is closed (`docs/decisions/2026-12-29-db-quiet-faults.md`).
