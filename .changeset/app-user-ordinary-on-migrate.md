---
'@sssb/kit': minor
---

### Migrating refuses an `app_user` that bypasses row-level security

**Kind.** operator

**Action.** required

**What changed.** Every migrate (`migrateToLatest`, the Migrator, the fake database on `pnpm dev`) now checks
`app_user`, the role every `withTenant` transaction runs as, before and after running migrations, and fails, naming
what it found, if the role is a superuser, bypasses row-level security, has any other attribute, holds a parameter
privilege or owns a database or tablespace, is a member of a predefined (`pg_*`, `rds_*`) or attributed role, owns
a relation, schema, function or type outside the system schemas, or is a member of a role that owns one or that runs
the migrations; and it holds each
role the app names in `appRoles` to the rule the conformance suite's `app-roles` check does. Migration 0001 adopts an `app_user` that already exists,
so on a server where another product created one, tenant isolation could be off with every test green.

**To adopt.** Nothing, where SSSB's migrations created `app_user`. On a server shared with something else, run
`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN (current_user, 'app_user')` before upgrading
(both `f, f`); if the migrate refuses the role, correct it as its message says (`ALTER ROLE app_user NOBYPASSRLS`;
`REVOKE <role> FROM app_user GRANTED BY <grantor>`, for the direct membership, as `pg_auth_members` records its grantor) and migrate again.
