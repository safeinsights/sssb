# An app may take its row locks before an erasure changes its tables

2026-12-29 · `feat/erasure-lock-hook` · safeinsights/sssb#1348

An erasure changes the inventory's plain tables in one transaction, meeting the rows in an order of its own. An app's change
that locks several of those rows in another order can deadlock with it. The inventory now takes an optional `lock` hook,
called in that transaction before the first table.

- **Reproduced first.** On real Postgres, through the `pg` driver and through the RDS Data API's emulator, a change and an
  erasure that wanted the same two rows in opposite orders ended with one aborted (`40P01`). Which one depends on the
  timing: the erasure when the change closed the cycle at once, the change when it did so after two seconds. With the
  locks taken first, both finished either way.
- **Why not only a retry of the app's change on `40P01`.** A retry covers more, two changes of the app's own included, and
  needs no order. But an app can write one today without SSSB, it costs a wait of about a second first
  (`deadlock_timeout`), and it is right only where the change may run twice. An app cannot reach the erasure's transaction
  at all. The hook is one optional function, so it is worth having, and the guide names the retry beside it. SSSB ships no
  retry helper.
- **It is handed `trx`, and no `db` or `storage`.** A second `withTenant` on a row the hook had locked was still waiting
  after five seconds on both drivers: the outer transaction waits in the server's own code, where Postgres sees no cycle.
  An app can still reach a port it put in `appContext`; the simulated database refuses that, and the guide warns of it.
- **Lock only, held to it as far as costs nothing.** Its `trx` refuses a statement that opens as anything but a read
  (`locksOnly`, the check read-only tenant work already makes, a little stricter), a `RESET ROLE` and a plain
  `set_config` among them. A read-only transaction cannot hold it, since Postgres refuses a row lock in one. The check
  reads only a statement's opening, so a write inside a `WITH` gets through, among other forms. Asking the database whether
  anything was written would cost a call on every run, for a mistake the contract already names.
- **The running request is checked after the hook, not before.** A `set_config` that got through could move the
  transaction to another tenant, where every table's statement matches nothing. Measured with the check first: the
  erasure ended `done` with the person's rows untouched. The check reads the request under the same policy, so after the
  hook it finds none and the step fails, at no extra call. The same statement says which role it runs as, and any but
  `app_user` is refused: a moved role still erased the rows, but as the server's own login. An app without the hook sends
  the statements it sent before. What it gives up is small: a call with no running request takes the locks before it is
  refused, and lets go of them. A hook that keeps its `trx` and sends a statement after it has returned can still get past
  the check; that takes deliberate code.
- **`forNoKeyUpdate()`, not `forUpdate()`, for a row the erasure keeps.** That is the lock its own `UPDATE` takes. The first
  draft said `forUpdate()`, which conflicts with the lock an insert takes on the row it references. A review found it, and it was measured on
  real Postgres: an insert of two children, and an erasure it had never made wait, deadlocked once the hook locked `FOR UPDATE`. With
  `FOR NO KEY UPDATE` neither waited, and the app's own change still took its turn. The
  exception is a kept row whose erased column is a key column of a unique index a foreign key could use: its `UPDATE`
  takes the stronger lock, so a hook that took the weaker one would leave it to wait again with its locks held.
- **On every run that erases the tables,** the settle pass and a replay after a restore included, since each changes them.
- **A step code of its own, `step-4.lock`,** so an operator can tell a hook that fails from a table that does. It
  covers the check after the hook too, so a hook that swallowed a failed statement is recorded under it.
- **No limit of its own on the wait.** The hook waits as the erasure's own statements do. A hook that would rather fail
  than wait uses `.noWait()`.
- **Generated erasers stay outside.** Each runs in a transaction of its own over one table, so none waits while it holds
  another table's rows. A change that locks several rows of one such table can still meet it; `app_user` rarely may.

What it does not cover: a row that comes to name the person after the hook has looked is met in the table's own
statement, unlocked until then.
