---
'@sssb/kit': patch
---

### Personal-data requests table and the person eraser (migration 0023)

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0023 adds the tenant table `personal_data_requests` (FORCE row-level security,
SELECT, INSERT and UPDATE for `app_user`, no DELETE) and two functions: `sssb_erase_person`, a `SECURITY DEFINER`
function only `app_user` may run, which cuts one person out of the framework's tables in the tenant `withTenant` set
(their notifications and preferences deleted, their agreement acceptances and audit rows kept under a pseudonym, their
jobs, schedules, webhook endpoints and inbound mail unlinked), and `sssb_jsonb_replace_strings`, the pure helper it
walks JSON with. Nothing calls the eraser yet: the request service that does arrives in a later release. The
migration names only the objects it creates, so it runs the same before or after your own migrations.
