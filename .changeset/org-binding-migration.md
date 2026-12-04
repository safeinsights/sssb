---
'@sssb/kit': patch
---

### Migration 0026: an org row's identity-provider organization id

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0026 adds `organizations.provider_org_id`, nullable text of 1 to 255 characters,
unique across every tenant (one provider organization stands for at most one row), and grants `app_user` INSERT on it
but no UPDATE, so a request can give a new team its id but never bind, rebind or unbind one. The migration names only
the table it alters, so it runs the same before or after your own migrations. What it means for a deployment, and the
binding you must do, is the operator entry "Bind every org row to its identity-provider organization".
