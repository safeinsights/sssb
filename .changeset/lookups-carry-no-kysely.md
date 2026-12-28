---
'@sssb/kit': patch
---

### A static demo whose abilities seam looks a tenant or team up carries no Kysely

**Kind.** none

**Action.** none

**What changed.** Since 0.41.0, importing `tenantIdForSlug`, `orgIdForSlug` or `sessionOrgOf` in a module the static demo
bundles, such as the abilities seam, put about 38 KB of Kysely in the demo. It adds none now. The statements the lookups
send, and the number of calls they make on the RDS Data API, are unchanged.
