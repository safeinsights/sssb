---
'@sssb/kit': minor
'@sssb/create': minor
---

### A migration's backfill that would change no row on a deployment fails the contract tests

**Kind.** seam

**Action.** required

**What changed.** A tenant table's `FORCE ROW LEVEL SECURITY` holds its owner, which is who migrates a deployment, and a migration has no tenant. So a migration's own `UPDATE` or `DELETE` on such a table changed no row there and reported no error, and a foreign key added to an existing column was marked valid without its rows being checked. No gate saw it: `pnpm dev` and the unit tests migrate as a superuser, and the contract tests migrate empty tables. The contract tests' owner pass (`contract-owner-pass`, and the one in `contract-data-api`) now fails such a statement in any of the app's migrations, `up` or `down`, naming the migration, the table and the fix. Nothing changes in how a deployment migrates.

**To adopt.** Run `pnpm test:contract`. It names the first migration it refuses; deal with that one and run it again until it passes.

1. A migration that has not run on a deployment: lift `FORCE` around the statement, in the migration (the guide's `data` topic). For a foreign key, lift it on both tables that have it.

    ```ts
    await sql`ALTER TABLE items NO FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`UPDATE items SET updated_at = created_at`.execute(db)
    await sql`ALTER TABLE items FORCE ROW LEVEL SECURITY`.execute(db)
    ```

2. A migration that has run on a deployment: do not edit it. **Look at the deployment's rows**, since its backfill most likely changed none, and repair them with a new migration that lifts `FORCE` as above and touches only the rows that are still wrong. After `ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now()`, for example, every row that was there holds the one instant the migration ran, so rewrite the rows that still hold it, and leave those a person has changed since. That instant is the value most of the old rows share: read it from the table before you write the repair, not from the time Kysely recorded for the migration. For a foreign key, lift `FORCE` on both tables, drop the constraint, mend the rows that point at nothing, and add it again. Then name the old migration, with its reason, in `src/app-config/db/rls-proofs.ts`:

    ```ts
    import type { RlsMigrationExceptions } from '@sssb/kit/db/rls-proofs'

    export const rlsMigrationExceptions: RlsMigrationExceptions = {
        '1009_item_updated_at': 'ran on the deployment and changed no row; 1012_item_updated_at_repair fills them in',
    }
    ```

3. A migration that is right because it sets `app.current_tenant` to each tenant itself: name it there too, saying so.

Read your migrations for loops over the tenants, and for branches on what a table holds, as well: on the contract tests' empty database neither is reached, so the check cannot judge them.

If you call `runOwnerPass` (`@sssb/kit/db/owner-pass`) with a `migrate` of your own, it is now handed the registry as its second argument and must run that one: `migrate: (db, registry) => migrateRegistryToLatest(db, registry)`.
