---
'@sssb/kit': patch
---

### Check that the server's database role cannot bypass row-level security

**Kind.** operator

**Action.** optional

**What changed.** Nothing in SSSB. The `kysely` fault this release closes reached other tenants' rows only where the role your server connects as holds `SUPERUSER` or `BYPASSRLS`, so this is the time to look.

**To adopt.** Run this against each deployed database, as that role: with `psql` and the server's `DATABASE_URL` on `pg`, or with `aws rds-data execute-statement` and the secret at `DATABASE_SECRET_ARN` on the RDS Data API.

```sql
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;
```

Both must be `false`. If either is `true`, row-level security does not hold that role, whatever your `kysely` version: connect the server as an ordinary role (cutover row `db-role-not-superuser`).
