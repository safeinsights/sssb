# A migration's statement that row-level security filters fails the owner pass

2026-12-28 · `fix/migration-backfill-gate` · safeinsights/sssb#1334

`FORCE ROW LEVEL SECURITY` holds a table's owner, and a deployment migrates as an ordinary owner with no tenant set. So
a migration's `UPDATE` on a tenant table changed no row there, with no error. The contract suite's owner pass now refuses
such a statement (`packages/kit/src/db/migration-row-security.ts`).

- **`row_security = off`, not a scan of SQL text and not a planted row.** With it off, Postgres refuses a statement a
  policy would filter instead of filtering it, when it plans the statement, so an empty table refuses too. A scan would
  have to read a query builder's calls and the body of a `DO` block; a planted row needs a valid row for any table.
- **A foreign key is the same fault, so its refusal stands.** Measured on PostgreSQL 18.4 as an ordinary owner, with
  `FORCE` on both tables and a row pointing at nothing: `ADD CONSTRAINT ... FOREIGN KEY` succeeds and
  `convalidated` is true. From a table without row-level security to one with `FORCE`, it fails on a row that is good.
  With `FORCE` lifted on both, it finds the orphan. `ADD COLUMN ... REFERENCES` without a default, and a key in
  `CREATE TABLE`, are not refused: there are no values to check. A key added by a statement of its own is, even to a
  column that is still empty, since the check cannot tell; lifting `FORCE` around it does no harm.
- **Around each migration, not on the role or the connection.** Setting it transaction-locally before each `up` and
  putting it back after lets the message name the migration, lets one be excepted, works on both transports, and cannot
  reach the proofs, which need the policies applied. The pass fails if a transport ran a migration from any registry but
  the one it was handed, or if a migration ended with the setting back on.
- **Never in the migrator a deployment runs.** It would stop a migration that is right because it sets each tenant.
- **Exceptions are `rlsMigrationExceptions`, in the seam's `db/rls-proofs` module,** beside `rlsPolicyExceptions` and
  `rlsDefinerExceptions`, rather than an option of `contractSuite`: it is the same kind of statement, both transports
  read it with nothing threaded through, and an app finds the three in one file. Each entry names one of the app's
  migrations and a reason. Unlike its siblings, an entry the check did not need is not failed as stale: finding out
  would take running the migration twice.
- **An app's `down`s run too,** newest first, each in a savepoint, in a transaction that is rolled back. SSSB never
  runs one, so a `DELETE` there was the least likely to be noticed. A `down` that fails for a reason of its own (one that
  throws because it cannot be undone) is a warning, not a failure, and the older ones still run: whether an app keeps
  its `down`s working is not this check's to decide.
- **`check_function_bodies` goes off with it.** Creating a function in the SQL language plans its body, so one that
  names a forced table was refused though the migration never ran it. The superuser's passes still check bodies.

What it does not see: a statement not reached on an empty database (the body of a loop over the tenants, a branch on what
a table holds, a function or a trigger that runs once a row), and a refusal a migration catches and does not throw
again. Putting a tenant there would reach the loops, but every right one would then need an exception.

The framework's migrations, both apps' and the fixture's pass, `up` and `down`.

**Since then (2026-12-29):** a refusal the migration itself catches now fails the pass (safeinsights/sssb#1366,
`docs/decisions/2026-12-29-db-quiet-faults.md`). One that plpgsql's own `EXCEPTION` catches is still not seen.
