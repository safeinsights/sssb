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

Then check that `pnpm why -r kysely` shows 0.29.10 or later and nothing older (move an exact version by hand, in a `package.json` or your catalog; if it stops at 0.29.9, your `minimumReleaseAge` is longer than 0.29.10 is old: add `kysely@0.29.10` to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml` and run it again). Upgrading `@sssb/kit` alone does not move an older `kysely` your lockfile holds, and nothing stops you there: pnpm prints a warning (`Issues with peer dependencies found`, which `pnpm peers check` lists) and `sssb doctor` does not look at the version.

Whether the fault could reach other tenants' rows depends on the role your server connects as: the operator entry "Check that the server's database role cannot bypass row-level security" says how to look.
