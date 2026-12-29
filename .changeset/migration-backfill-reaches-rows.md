---
'@sssb/kit': minor
'@sssb/create': minor
---

### A migration's backfill may have changed no row on your deployment, and the contract tests now fail it

**Kind.** seam

**Action.** required

**What changed.** A tenant table's `FORCE ROW LEVEL SECURITY` holds its owner, which is who migrates a deployment, and a migration has no tenant. So a migration's own `UPDATE` or `DELETE` on such a table changed no row there, a `SELECT` (an `INSERT … SELECT` or a `CREATE TABLE … AS` that copies its rows) read none, and neither reported an error; and a foreign key added to an existing column was marked valid without its rows being checked. No gate saw it: `pnpm dev` and the unit tests migrate as a superuser, and the contract tests migrate empty tables. The contract tests' owner pass (`contract-owner-pass`, and the one in `contract-data-api`) now fails such a statement in any of the app's migrations, `up` or `down`, naming the migration, the table and the fix. Nothing changes in how a deployment migrates.

**To adopt.** Run `pnpm test:contract`. It names the first migration it refuses; deal with that one and run it again until it passes. `SELECT name, timestamp FROM kysely_migration` on each deployment lists what has run there. If you cannot read it, treat the migration as one that has run, and ask.

1. A migration that has not run on a deployment: lift `FORCE` around the statement, in the migration (the guide's `data` topic). For a foreign key, lift it on both tables that have it.

    ```ts
    await sql`ALTER TABLE items NO FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`UPDATE items SET updated_at = created_at`.execute(db)
    await sql`ALTER TABLE items FORCE ROW LEVEL SECURITY`.execute(db)
    ```

2. A migration that has run on a deployment: do not edit it. **Look at the rows of every deployment**, since its backfill most likely changed none. The tables' owner sees no row either, so a plain `SELECT` answers as if the table were empty. Lift `FORCE` to look, as the owner, and roll back:

    ```sql
    BEGIN;
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE items NO FORCE ROW LEVEL SECURITY;
    SELECT updated_at::text, count(*) FROM items GROUP BY 1 ORDER BY 2 DESC LIMIT 5;
    ROLLBACK;
    ```

    Send that as one transaction in one session (`psql` does), never from a console that commits each statement, which would leave `FORCE` off. Over the RDS Data API, call `aws rds-data begin-transaction`, send the three middle statements one at a time with `execute-statement --transaction-id`, then `rollback-transaction`. The table is locked until the `ROLLBACK`, so requests that use it wait.

    Then repair them with a new migration that lifts `FORCE` as above and touches only the rows that are still wrong. After `ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now()`, for example, every row that was there holds the one instant that migration ran, usually the value most of the old rows share. A bulk edit or an import by the app shares one instant too, and rewriting that one would undo it, so check yours against `kysely_migration`, whose time for the migration is at it or shortly after. Each deployment has an instant of its own, so name them all, and `now()` for a database that runs both migrations at once:

    ```ts
    await sql`UPDATE items SET updated_at = created_at
        WHERE updated_at IN ('<production text>', '<staging text>', now())`.execute(db)
    ```

    Rows changed since keep their value. Copy each instant as the text above prints it: a JavaScript `Date` drops the microseconds, and the repair then changes no row and says nothing. Look again once it has run. Where the default is a value a person may also have chosen, it cannot tell you which rows are wrong: decide by when each row was made and by its audit trail. For rows that a `SELECT` should have copied, lift `FORCE` on both tables and copy only those the target still lacks (`WHERE NOT EXISTS …`).

    For a foreign key, lift `FORCE` on both tables, drop the constraint, mend the rows that point at nothing, and add it again.

    The exception below silences the test and repairs nothing, so it comes last. An agent that cannot reach the deployments stops here, leaves the test red and asks a person. Once the repair is written, name the old migration, with its reason, in `src/app-config/db/rls-proofs.ts`:

    ```ts
    import type { RlsMigrationExceptions } from '@sssb/kit/db/rls-proofs'

    export const rlsMigrationExceptions: RlsMigrationExceptions = {
        '1009_item_updated_at': 'ran on the deployment and changed no row; 1012_item_updated_at_repair fills them in',
    }
    ```

3. A migration that is right because it sets `app.current_tenant` to each tenant itself: name it there too, saying so.

Read your migrations for loops over the tenants, and for branches on what a table holds, as well: on the contract tests' empty database neither is reached, so the check cannot judge them. Nor does it see a statement whose error the migration itself catches and rolls back to a savepoint.

If you call `runOwnerPass` (`@sssb/kit/db/owner-pass`) with a `migrate` of your own, it is now handed the registry as its second argument and must run that one: `migrate: (db, registry) => migrateRegistryToLatest(db, registry)` (`@sssb/kit/db/migrate`).
