# Three database faults that went unnoticed now say so

2026-12-29 · `fix/db-quiet-faults` · safeinsights/sssb#1366, safeinsights/sssb#1301, safeinsights/sssb#1309

## A migration that catches the refusal itself fails the owner pass (safeinsights/sssb#1366)

The owner pass judged what a migration threw, so one that caught Postgres's refusal and rolled back to a savepoint passed.

- **The refusal is read off the connection.** `packages/kit/src/db/migration-row-security.ts` replaces the connection's
  `executeQuery` while a migration runs, as Kysely's own driver does to log a query. Kysely's `log` is an option of an
  instance the pass is handed already made, and a plugin sees results, never errors.
- **A caught refusal always fails.** No migration is known that may try a filtered statement and carry on. One that must
  is named in `rlsMigrationExceptions`, as before.
- **A function that turns `row_security` on in its own settings fails the migration that leaves it,** in this check and not
  in the RLS coverage check, which reads settings for `role`. The coverage check knows functions and not migrations, so
  it could not honour `rlsMigrationExceptions`; and the setting is a fault only of the owner pass, being on anyway in a
  deployment. Each migration answers for the functions it adds, so one named exception does not fail the next migration.
  A function that turns the setting off passes: its body refuses, here and on a deployment. A `down` is not held to this,
  since one that undoes a repair puts such a function back.
- **Still not seen:** a refusal plpgsql's `EXCEPTION` catches, which never leaves the server, and a migration that turns
  the setting on and off again, or makes such a function, calls it and drops it. The check is for mistakes.

## A `DATABASE_URL` with `query_timeout` is refused at boot (safeinsights/sssb#1301)

`pg` applies `query_timeout` on its own side: it stops waiting and tells Postgres nothing. Run against PostgreSQL through a
proxy that held one answer back past the timeout: with the `begin`'s late, the next `INSERT` on that connection
reported success inside a transaction nobody commits; with the `commit`'s late, the caller got `Query read timeout` and the
row was kept. `?query_timeout=0` failed every query, since `pg` reads the text `0` as a timeout of no time. An empty value is
no timeout to `pg`, so it is let by: a template may leave one, and refusing it would stop a server for nothing.

- **Refused, though it can stop a server that serves today,** as the TLS parameters are, by `createRealDb` and before it by
  `assertRealEnv`, under the cutover row that holds the URL (`cloud-accounts`). The other way was to close a connection
  released with a query in flight. It needs `pg`'s private queue, and does nothing for the `commit`.
- **The message names `statement_timeout` as a parameter of its own,** `?statement_timeout=30000`, not through `options`.
  `pg` sends either to Postgres when it connects, and both ended the statement and left the connection usable. The plain
  one needs no escaping.
- Neither `SssbApp`, the Migrator nor any document of SSSB's writes a `query_timeout`. Only a URL somebody wrote can hold one.

## The simulated database ends a transaction left open (safeinsights/sssb#1309)

It has one connection, so a transaction Kysely left open was the one the next query ran in, as `app_user` and in its
tenant. `packages/kit/src/adapters/fake/pglite-dialect.ts` now rolls it back when the connection is released, before the
next caller takes it, and warns as both real transports do. The warning moved to
`packages/kit/src/adapters/open-transaction.ts`, since a fake never imports `adapters/real`.

Whether one is open is what the driver itself began and ended on that connection, as on the Data API. pglite's
`isInTransaction()` was tried and dropped: the simulated world has two handles over one pglite, the seeder's and
everyone's, each with its own turn on it, and it cannot say whose transaction it sees, so one handle ended the other's.
The cost is that a `begin` sent as SQL text is not seen here, where `pg` closes the connection. The flag keeps a handle
from ending a transaction when it began none. It could not keep apart two handles each inside one at the same moment:
pglite has one session. They never are, since everyone's waits until the seeder's is done.
