---
'@sssb/kit': minor
---

### `kysely` 0.29.10 or later: older ones can run a query after its transaction rolled back

**Kind.** seam

**Action.** required

**What changed.** `@sssb/kit`'s peer range for `kysely` is now `^0.29.10` (it was `^0.29.7`). Under 0.29.9 and earlier, a `withTenant` that starts several queries at once (`Promise.all`) and then fails for a reason of its own could still send a query that was waiting its turn, after the rollback: outside the transaction, as the role the server connects as, with no tenant set. The caller was told that the work failed. It happens on both the `pg` and the RDS Data API transports. If that role is held by row-level security, the late query finds no rows in a tenant table. If it holds `SUPERUSER` or `BYPASSRLS`, **the query reaches every tenant's rows, and a write is committed**. 0.29.10 refuses the query.

**To adopt.** From the workspace root:

```sh
pnpm update -r kysely
```

Then check that `pnpm why -r kysely` shows 0.29.10 or later and nothing older (an exact version in a `package.json` is moved by hand). Upgrading `@sssb/kit` alone does not move an older `kysely` your lockfile holds, and nothing stops you there: pnpm prints a warning (`Issues with peer dependencies found`, which `pnpm peers check` lists) and `sssb doctor` does not look at the version.

Check the role your server connects as too, connected as that role. Both columns must be `false` (cutover row `db-role-not-superuser`):

```sql
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;
```
