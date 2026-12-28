---
'@sssb/kit': minor
---

### A database role of your own on the RDS Data API needs `USAGE` on schema `public`

**Kind.** operator

**Action.** required

**What changed.** The Data API driver now asks for a new statement's parameter types through `public.sssb_describe`
(migration `0047_describe_statement`), as whichever role the transaction runs as. A role with no `USAGE` on schema
`public` cannot reach it, so the first transaction under such a role on each new server can fail with
`permission denied for schema public`, before the driver goes back to asking the old way.

**To adopt.** Nothing to do unless your app is on the Data API and switches to a database role of its own that has no
`USAGE` on schema `public`; `app_user` has it. Otherwise, before you deploy the upgraded app, run this on each deployment's
database, connected as its owner, once per such role:

```sql
GRANT USAGE ON SCHEMA public TO your_role;
```
