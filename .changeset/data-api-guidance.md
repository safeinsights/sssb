---
'@sssb/kit': patch
---

### Guide rules for transactions and audited reads, and a recipe for the Data API

**Kind.** none

**Action.** none

**What changed.** The guide's `data` topic has two new rules, which no check enforces: never open one `withTenant` after
another where one would hold both, and a read that must be on the audit trail commits its audit row before it answers.
SSSB's recipe `data-api-calls`, in its repository, says what adds RDS Data API calls and what saves them, with counts.
