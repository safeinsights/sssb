---
'@sssb/kit': patch
---

### Guide rules for transactions, audited reads, SQL text and module state, and a recipe for the Data API

**Kind.** none

**Action.** none

**What changed.** The guide's `data` topic has new rules, which no check enforces: don't open one `withTenant` after
another for work one would hold; a read that must be on the audit trail commits its audit row before it answers; and a
value from a request reaches SQL only as a parameter, never in its text. It also says when work may be read-only, which
has its own entry. The `vendors-and-environment` topic says that state at the top of a module of yours exists once for
pages and once for route handlers, so a limit, a lock or a count belongs in the database.
SSSB's recipe `data-api-calls`, in its repository, says what adds RDS Data API calls and what saves them, with counts.
