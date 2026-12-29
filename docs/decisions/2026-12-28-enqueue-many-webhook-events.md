# Many webhook events are queued in one call, in inserts of at most 250 deliveries

2026-12-28, branch `feat/enqueue-webhook-events-in`, safeinsights/sssb#1338.

A job that emits an event for each record it changes called `enqueueWebhookEventIn` once a record: three statements an
event, each an HTTPS call on the RDS Data API. `enqueueWebhookEventsIn(db, trx, events)` takes the list. The single call
is now a call of it, so there is one implementation.

**One call may hold several teams' events**, as `recordAuditEventsIn` does. The endpoints of all the teams named are
read in one statement (a further one for each 1,000 teams more, for the same limit as the insert's below), and each
event is matched to its own team's. The match is made in JavaScript, where the single call left it to Postgres, so it
compares the ids as Postgres does, whatever their capitals, braces or hyphens: compared as text, an event whose team
id came in capitals would have been dropped with no error.

**An event for another tenant's team queues nothing and is not an error**, as before. Row-level security hides that
team's endpoints, so to this code it is a team with none. Telling the two apart would take a read of `organizations` on
every call.

**The insert has two bounds, both the Data API's.** Its limits, read in AWS's documentation on 2026-12-28:

- A statement's text is at most 65,536 characters (`ExecuteStatement`, field `sql`). The driver sends about 190
  characters for each delivery, so 250 deliveries are about 47,000. This is the bound a batch of small payloads meets.
- A request is at most 4 MiB, headers and JSON notation included. The `BatchExecuteStatement` reference says so of "the
  HTTP request submitted through the Data API"; the `ExecuteStatement` reference gives no size. An insert holds at most
  3 MiB of payloads, measured as they are sent (JSON inside JSON), which leaves the rest of the request 1 MiB.
- No limit on the number of parameters is documented. Postgres's own, 65,535, is far off: a delivery has four.

The same lots go to every transport, so a batch does not behave differently on the one an app does not test. All of a
batch's inserts are on the caller's transaction. A single payload larger than 3 MiB goes in an insert of its own, and the
Data API may refuse it, as it would have before.

Rejected: one insert that selects from a single JSON parameter, whose text would not grow with the batch. It needs
engine SQL of its own in the database family, to save one call for each 250 deliveries.

**What a large batch does to the drain.** Queueing sends nothing. A tick starts at most 100 deliveries
(`DEFAULT_DRAIN_MAX_ITEMS`), none after 16 seconds under a 30-second server limit, and takes the tenants in turn. So
2,000 deliveries take at least 20 ticks, 100 minutes at one every five minutes; every other drain of the tick has a
window of its own, and every other tenant keeps its turn. Within the tenant it is different: a tick lists the tenant's
oldest due deliveries first, whichever team's they are, so an event another of its teams queues later waits until the
backlog is nearly gone. That was so before, for a loop of single calls. The guide now says it, and
safeinsights/sssb#1349 has the design.

`recordAuditEventsIn` splits nothing, so on the Data API a list of more than 233 rows fails (safeinsights/sssb#1350).

**Later the same day** (safeinsights/sssb#1349 and safeinsights/sssb#1350,
`docs/decisions/2026-12-28-deliveries-by-endpoint-in-turn.md`): a tick now takes a tenant's endpoints in turn, so an
event for another endpoint no longer waits behind a backlog, and the guide says that instead. `recordAuditEventsIn` now
writes one insert for each 200 rows, so a long list no longer fails on the Data API.
