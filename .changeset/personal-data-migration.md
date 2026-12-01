---
'@sssb/kit': patch
---

### Personal-data requests table and the person eraser (migration 0023)

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0023 adds the tenant table `personal_data_requests` (FORCE row-level security,
SELECT, INSERT and UPDATE for `app_user`, no DELETE) and two functions. `sssb_erase_person` is a `SECURITY DEFINER`
function only `app_user` may run, and only for an erase request of the tenant that is running or settling. It cuts one person out
of the framework's tables in the tenant `withTenant` set: their notifications and preferences deleted, their agreement
acceptances and audit rows kept under a pseudonym, and their jobs, schedules, webhook endpoints, webhook payloads and
inbound mail unlinked. `sssb_jsonb_replace_strings` is the pure helper it walks JSON with. Nothing calls the eraser
yet: the request service that does arrives in a later release. The migration names only the objects it creates and
the framework tables the eraser writes, so it runs the same before or after your own migrations.
