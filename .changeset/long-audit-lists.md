---
'@sssb/kit': patch
---

### A long list of audit rows is recorded on the RDS Data API

**Kind.** none

**Action.** none

**What changed.** `recordAuditEventsIn` wrote its whole list in one insert. On the RDS Data API, which takes at most
65,536 characters of SQL a statement, a list of more than about 230 rows failed and rolled back the change it recorded.
It now writes one insert for each 200 rows, in the same transaction; a list of up to 200 still takes one statement. Two
of SSSB's own writes failed there the same way and no longer do: revoking every live personal token of a tenant after a
database restore, and starting the replay of a tenant's erasures after a restore that undid many hundreds of them. `pg`
and `pnpm dev` were not affected.

**Now deletable.** A loop of your own that hands `recordAuditEventsIn` its rows a few hundred at a time only to keep the
statement small. Keep one that commits in batches.
