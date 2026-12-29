---
'@sssb/kit': minor
---

### The contract tests fail a migration that catches row-level security's refusal

**Kind.** seam

**Action.** required

**What changed.** The owner pass of `pnpm test:contract` fails a migration whose statement row-level security would filter
on a deployment. A migration that caught that error itself, and rolled back to a savepoint, still passed. It now fails,
naming the table. So does a migration that leaves a function whose own settings turn `row_security` on
(`CREATE FUNCTION … SET row_security = on`), since the function's body hid from the check. Only the contract tests
changed: no deployment behaves differently, and no migration runs differently there.

**To adopt.** Run `pnpm test:contract`. If it names a migration that has run on no deployment, lift `FORCE` around the
statement, as the guide's `data` topic shows, or drop the function's setting, which is on without it. If the migration has
already run on a deployment, never edit it: its statement changed no row there. Write the repair as a new migration, as
0.43.0's release notes say, then name the old one, with its reason, in `rlsMigrationExceptions`
(`src/app-config/db/rls-proofs.ts`). A function's setting itself
needs no repair, only the exception: the check judges the migration that made the function, whatever a later one does. But
if a migration that has run on a deployment also called the function to change rows of a table with `FORCE`, it changed
none there: write that repair first.

A refusal that plpgsql's own `EXCEPTION` block catches is still not seen: read your `DO` blocks and functions for one.
