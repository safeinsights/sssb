---
'@sssb/kit': patch
---

### Migration 0029: an index for paging a team's audit trail

**Kind.** migration

**Action.** optional

**What changed.** Framework migration 0029 adds `audit_events_org_at_id_idx` on
`audit_events (tenant_id, org_id, at DESC, id DESC)`, the index a page of one org's trail, newest first, reads
(safeinsights/sssb#473). Inserts into `audit_events` wait while it builds, so on a deployment with a large trail run
the upgrade at a quiet time. It names only the index it creates, so it runs the same before or after your own
migrations.

**To adopt.** If your app pages its audit trail and built its own index on `audit_events` for that (an
`audit_events_keyset_idx`, say), drop it in a migration of your own once this one has run; a second index over the
same columns only slows every audited write. Nothing to do otherwise.

**Now deletable.** An app migration that creates an index on `audit_events` over `org_id`, `at` and `id` for paging.
