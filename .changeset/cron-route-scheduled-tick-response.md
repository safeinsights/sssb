---
'@sssb/create': minor
---

### The starter's cron route answers through `scheduledTickResponse`

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's `src/app/api/webhooks/cron/route.ts` is
`withWebhookSecret(() => scheduledTickResponse())`, which answers a tick whose database could not be reached, or which
could not finish, with a 503 and `Retry-After` (the operator entry on the tick says when). Its `route.test.ts` checks
`wakeMs` in the answer and a 503 for a database that cannot be reached.

**To adopt.** Apply the route's one-line change and the test's new case by hand, as the operator entry's "To adopt"
shows.
