# SSSB app guide: Data

Read this before writing a query, a migration, a table, a database role or function, or a paged list. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- Tenant-scoped queries run only inside `db.withTenant()`. `getDb()` is banned in every module under `src` and
  `config` (`sssb/no-raw-db-handle`); tests are exempt, except a route's or a screen's. A module that truly needs the raw
  client is a named entry, with its reason, in the app's `lint-exceptions.mjs`: a path relative to the app, one
  existing file per entry, never a glob or a directory.
- A change made in the database writes its audit row in its own transaction: `await recordAuditEventIn(db, trx, {...})`
  (`@sssb/kit/db/audit`) inside the `withTenant` that makes the change, so both commit or neither does. It takes no
  `tenantId`: the tenant is the transaction's. Let what it throws end the transaction, never a `catch` that carries on.
  Where SSSB makes the change for you (`submitJob`, the webhook endpoints' functions, `recordAcceptance`), pass the
  audit row as its last argument, `(trx, row) => recordAuditEventIn(db, trx, {...})`. A change a provider makes (a
  role at the identity provider) has no transaction to share: record it with `recordAuditEvent(db, {...})` once the
  call has returned. An outbound webhook event for the change is queued the same way, in its transaction:
  `await enqueueWebhookEventIn(db, trx, { orgId, kind, payload })` (`@sssb/kit/db/webhooks`), never after the commit; for
  a batch of changes, `enqueueWebhookEventsIn` takes a list, as `recordAuditEventsIn` does.
- A read that must be on the audit trail (revealing a secret, say) writes its row before it answers: after `authorize`,
  do the read, any count its rate limit needs and `recordAuditEventIn` in one `withTenant`, and return what was read
  only once that has resolved, so only after the commit. A refusal that is counted or recorded has to commit too: return
  it from the block and throw after, since a throw inside rolls its row back. A limit that must hold against requests at
  the same instant takes a lock first. Where the read is a page of `keysetPage`, which opens its own `withTenant`, write
  the row once the page is read and answer once it has committed. Never write the row after the response (`after()`, a
  timer), and never carry on past its failure.
- Inside `withTenant`, use only the `trx` you are handed. A second `withTenant`, a `recordAuditEvent`, or any function
  that takes `db` and opens a transaction commits apart from yours on real Postgres; the simulated database, which has
  one connection, throws. On `pg` it takes a second of the server's five connections while yours holds the first: with
  all five held so, each waits for the others until SSSB refuses it, once no connection has been given back for 18
  seconds (`DatabaseUnavailableError`, a 503), with a line in the server's log that names the likely cause.
- Don't open one `withTenant` after another for database work that one would hold: each costs a begin, a scope and a
  commit of its own, and on the RDS Data API each of those is an HTTPS call. Two are right where something else comes
  between them (a provider, a model, storage, an HTTP call, slow computation: hold no transaction open over it), where
  `authorize` needs the row before the change (the authorization topic's two-sided subject), where one must commit
  whether or not the other does, where a failed statement is tried again, where a job commits in batches, or where a
  function of SSSB's opens its own (`keysetPage` does). Blocks already running side by side may stay apart, since the
  request waits for fewer calls.
- What else adds calls on the Data API, and what saves them, is SSSB's recipe `data-api-calls`, in its repository.
- Work that only reads may say so: `db.withTenant(tenantId, fn, { readOnly: true })`. On the RDS Data API each of its
  statements is then one HTTPS call, where a transaction adds three (a few kinds are read in a transaction all the same),
  so use it for a read on a person's path; `keysetPage` and the bell do. On every engine a statement that opens as
  something other than a read, or a raw `select set_config(`, is refused before it is sent, and the database
  refuses any other write or row lock (each error's `code` is `25006`, which a test can match). Its statements stand alone, so start independent ones together with `Promise.all`,
  and count on nothing one leaves for the next: no setting, no advisory lock (lost as soon as it is taken), no shared
  `now()`. A read that is audited, that must see your own write or that holds a lock stays in an ordinary `withTenant`.
  Reads that must agree with each other go in one statement: in an ordinary `withTenant` too, each statement sees what has
  been committed by then.
- The SQL text you run in `withTenant`, read-only or not, is trusted as your own code, and nothing below it stops a hostile
  one: a statement can set the role or the tenant itself, and on `pg` a text of several can commit and then write, out of
  read-only work too. So a value from a request goes in only as a parameter
  (`${value}`), and no text is built from one: no `sql.raw` of it, and no table, column or direction taken from it.
- A list that can grow pages through `@sssb/kit/db/keyset`, never a hand-rolled `LIMIT`/`OFFSET`. Parse the cursor
  with `parseDbKeysetCursor` and answer 400 when it is `invalid`; clamp the page size on the server; fix the
  `orderBy` column per route, never from the client. The page is read-only, so its `build` neither writes nor locks. `orderBy` is optional for a table with a `created_at` and required
  for one without (one whose time column has another name); when you pass it, type `build`'s parameter
  (`(trx: Transaction<DB>) => …`) so TypeScript reads the table before it checks the column.
- A paged table needs an index on what the page reads: `(tenant_id, org_id, created_at desc, id desc)`, with the column
  `orderBy` names, where it names one, in `created_at`'s place, and any column the list always filters by after `org_id`.
  Create it with the table (the generated app's is in `1002_items_keyset_index.ts`; once you have removed it, read it in
  SSSB's repository at your release). Without it every page scans the team's whole list, and no gate says so.
- The keyset's order column is a NOT NULL `timestamptz` (`created_at` unless `orderBy` names another). A list in the
  order of a date of your own (a visit's day) keeps a `timestamptz` column for it, written with the date (its midnight
  UTC, say), and orders by that; ordering by `created_at` instead lists by when rows were written, not by that date.
- A count arrives as a string: `count(*)`, `sum` of an integer and every `bigint` column are `int8`, which `pg` and the
  RDS Data API return as digits (a number cannot hold them all), and the simulated database and your unit tests return
  the same. Type it `eb.fn.countAll<string>()` and wrap it in `Number(...)` where you read it, never `row.n === 0` or
  `total + row.n`. `numeric` is a string too, `bytea` a `Buffer`, `date` a `'2026-10-03'` string. The conformance suite's
  RLS proofs read one row of these on every engine and fail a driver that drifts.
- App migrations live in `src/app-config/db/migrations/`, numbered 1001 and up (0001–0999 are the framework's), and
  are listed in `src/app-config/db/migrations/index.ts`. A new tenant table copies the RLS pattern of
  `src/app-config/db/migrations/1001_items.ts`, the generated app's first migration (once you have removed it, read it
  in SSSB's repository at your release), and its isolation proofs go in `src/app-config/db/rls-proofs.ts`.
  It takes `ENABLE` and `FORCE ROW LEVEL SECURITY` both: without `FORCE` the policy does not hold for the table's owner,
  which the server logs in as until `withTenant` switches to `app_user`, so a statement that ran outside that scope would
  reach every tenant's rows. The whole migration is below.
  Grant `app_user` only the row privileges a route needs (SELECT, INSERT, UPDATE, DELETE), never `GRANT ALL`: TRUNCATE
  ignores row-level security, and the RLS coverage check fails it, TRIGGER, REFERENCES and MAINTAIN. It also holds
  each permissive policy's expressions to that migration's predicate,
  `tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid`, alone or ANDed with more. A policy
  that isolates another way (through a join) is named with its reason in `rlsPolicyExceptions`, exported from
  `src/app-config/db/rls-proofs.ts` (`RlsPolicyExceptions`, `@sssb/kit/db/rls-proofs`), and proved there. Never grant
  a partition to `app_user`: query its parent, whose policies apply.
- The generated app's `1001_items.ts`, to copy for a new tenant table:

    ```ts
    import { Kysely, sql } from 'kysely'

    export async function up(db: Kysely<any>): Promise<void> {
        await db.schema
            .createTable('items')
            .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
            .addColumn('tenant_id', 'uuid', (col) => col.notNull().references('tenants.id'))
            .addColumn('org_id', 'uuid', (col) => col.notNull().references('organizations.id'))
            .addColumn('title', 'text', (col) => col.notNull())
            .addColumn('created_by_user_id', 'text', (col) => col.notNull())
            .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
            .execute()

        await sql`GRANT SELECT, INSERT, UPDATE ON items TO app_user`.execute(db)
        await sql`ALTER TABLE items ENABLE ROW LEVEL SECURITY`.execute(db)
        await sql`ALTER TABLE items FORCE ROW LEVEL SECURITY`.execute(db)
        // NULLIF: unset tenant context must mean zero rows, never a cast error — a session that has
        // ever SET LOCAL this GUC reports '' (not NULL) afterwards.
        await sql`
            CREATE POLICY tenant_isolation ON items
            FOR ALL
            USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        `.execute(db)
    }

    export async function down(db: Kysely<any>): Promise<void> {
        await db.schema.dropTable('items').execute()
    }
    ```

- A migration's own `UPDATE`, `DELETE` or `SELECT` on a table that already has `FORCE` reaches no row on a deployment,
  and reports no error: `FORCE` holds the table's owner, which is who migrates there, and a migration has no tenant. So
  lift it around the statement. The whole migration is one transaction, and the lift locks the table, so nobody reads it
  unprotected; requests that use it wait, or are refused, until the migration ends:

    ```ts
    await sql`ALTER TABLE items ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now()`.execute(db)
    await sql`ALTER TABLE items NO FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`UPDATE items SET updated_at = created_at`.execute(db)
    await sql`ALTER TABLE items FORCE ROW LEVEL SECURITY`.execute(db)
    ```

    A foreign key added to an existing column, or validated, is the same: Postgres reads the rows as the owner, finds
    none, and marks the key valid over rows that break it (or, from a table without `FORCE`, refuses good ones). Lift
    `FORCE` on both tables around it, whether or not the column holds anything yet. An `INSERT` into a table with
    `FORCE` fails there instead; rows a new table starts with go in before its `ENABLE`. Adding a column (with a
    default, or with a reference, but not both), a `NOT NULL`, a `CHECK` or an index needs no lift.

    `pnpm dev` and the unit tests migrate as a superuser, which reaches every row, so only the contract tests' owner
    pass fails such a statement, in an `up` or a `down`, on empty tables too, naming the migration and the table, and
    whether or not the migration catches the error. It fails a migration that leaves a function whose settings turn
    `row_security` on too. It cannot see one the migration does not reach on an empty database: the body of a loop over
    the tenants, or a branch on what a table holds. Nor does it see one whose error plpgsql's `EXCEPTION` catches, or one
    sent on a connection of the migration's own. A
    migration that has run on a deployment is never edited: if it is right, since it sets each tenant itself, or a later
    migration repairs the rows it missed, name it with that reason in
    `rlsMigrationExceptions` beside `rlsPolicyExceptions` (`RlsMigrationExceptions`, `@sssb/kit/db/rls-proofs`).
    The exception repairs nothing. Before you write the repair, look at every deployment's rows: the owner's own
    `SELECT` answers none, so lift `FORCE` to look, in one transaction that you roll back. A default of `now()` left each
    deployment an instant of its own: take it as text (`updated_at::text`), since a JavaScript `Date` drops the
    microseconds and matches no row. Check it against
    `kysely_migration`'s time for the migration, since the app's own bulk edit shares an instant too.

- A `SECURITY DEFINER` function runs as its owner, past row-level security, and EXECUTE on a new function goes to
  PUBLIC. So a migration that defines one revokes it (`REVOKE EXECUTE ON FUNCTION public.note_change() FROM PUBLIC`;
  a trigger still fires), or the RLS coverage check fails it, whatever schema it is in and whatever role passes
  `app_user` the EXECUTE. It fails one under an aggregate, a type or an operator family even when revoked, since
  Postgres calls those without asking the caller; and an invoker function whose settings carry `SET role`, which
  switches role as it runs. Where a route must call one, grant EXECUTE to `app_user` alone, name the function by its
  signature as the failure prints it, with its reason, in `rlsDefinerExceptions` beside `rlsPolicyExceptions`
  (`RlsDefinerExceptions`, `@sssb/kit/db/rls-proofs`), and prove there that it keeps to the request's tenant. An eraser
  `createPersonEraser` writes needs no entry: `provePersonEraser` proves it, and the check fails one nothing proves.
  Any other `SECURITY INVOKER` function runs as `app_user`, and the check does not read it. Never switch role in a
  function's body or a route (`SET ROLE`, `RESET ROLE`): inside `withTenant` that leaves `app_user` for the
  connection's own role, and no check can see it.
- A role is cluster-wide, so a migration that creates one of the app's own creates it only where it does not exist
  yet: a `DO` block that runs `CREATE ROLE reviewer NOLOGIN` only when
  `NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'reviewer')`. Keep it an ordinary role, before and after every
  migration: NOLOGIN, never CREATEDB, CREATEROLE, SUPERUSER, BYPASSRLS or REPLICATION, granted no privilege on a server
  parameter (`GRANT ... ON PARAMETER`), the owner of no database or tablespace, and a member of no role (at any depth)
  but `app_user` and the app's other named roles (`GRANT reviewer TO app_user` is fine;
  `GRANT pg_read_all_data TO reviewer` is not). Leave the framework's `app_user` ordinary too, since every later owner
  gets ADMIN on it as well: never change its attributes, give it no parameter privilege, database or tablespace, and grant it only
  the app's named roles, never a `pg_*` one; every migrate refuses an `app_user` that is not ordinary, owns a relation,
  schema, function or type, or is a member of a role that owns one or migrates, and a named role that is not ordinary, and says why. Name your role in `appRoles`, exported beside `appMigrations` from
  `src/app-config/db/migrations/index.ts`: `export const appRoles = ['reviewer'] as const`. The contract tests' owner
  pass grants a later database owner ADMIN on exactly those roles and `app_user`, as Aurora's master user holds on a
  role it created, and refuses a role that is not ordinary; the conformance suite's `app-roles` check fails a role the
  migrations create and `appRoles` does not name, a name they do not create, and a named role or `app_user` they leave
  more than ordinary. Never name `app_user` or a `pg_*` or `rds_*` role.
- After any migration or database change, run the contract tests on real Postgres (`pnpm test:contract` from the
  workspace root). After renumbering or renaming a migration, wipe
  the local `.data` first.
- The simulated database is one connection behind a mutex, so transactions never overlap under `pnpm dev` or in unit
  tests, and a race (two mints at the same instant that both pass a count, a `FOR UPDATE` or `SKIP LOCKED` path) cannot
  show there; a deployment's pooled connections can overlap at READ COMMITTED. Prove a path that depends on it with the
  contract tests on real Postgres (`pnpm test:contract`).
