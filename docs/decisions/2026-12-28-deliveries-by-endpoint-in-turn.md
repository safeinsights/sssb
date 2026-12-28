# A tenant's webhook deliveries are taken by endpoint in turn, with no new index

2026-12-28, branch `fix/audit-batch-and-delivery-turns`, safeinsights/sssb#1349.

A tick's delivery drain is fair between tenants (safeinsights/sssb#97) and was not inside one: it listed a tenant's 101
oldest due deliveries, so one endpoint's backlog filled the listing for as many ticks as it took to clear. A deployment
with one tenant has all its teams in that one.

**By endpoint, not by team.** An endpoint is what is slow or failing, and what a backlog is for. Turns by team would
leave a team's working endpoint behind its broken one. The cost is that a team with five endpoints takes five turns
where a team with one takes one, within the tenant; a tenant's share against other tenants does not change.

**In the listing and in the order of starting, both.** The listing takes every endpoint's oldest due delivery before any
endpoint's second (`row_number()` over each endpoint's due rows), so a backlog cannot fill it. The rows are then started
in the same turns, since a tick that runs out of time starts only some of them, and with slow endpoints that is a few.
The endpoints' order, and each endpoint's listed rows, are shuffled every tick, as the tenant's rows were: a row that
fails without its next attempt moving is the oldest every tick, and would otherwise take its endpoint's first turn
each time. So an endpoint's oldest deliveries are the ones a tick takes, and not in a promised order, as before.

**No index, so no migration.** Measured on Postgres 18.4 (the contract suite's embedded server), as `app_user` under
row-level security, one tenant with 40 endpoints and 200,000 finished deliveries beside the due ones; the median of five
runs of the listing, in milliseconds:

| Due deliveries | Before | In turn | In turn, per endpoint through an index |
| -------------- | ------ | ------- | -------------------------------------- |
| 2,000          | 0.7    | 1.3     | not measured                           |
| 50,000         | 7.0    | 23.2    | not measured                           |
| 200,000        | 30.0   | 108.9   | 0.4                                    |

Both listings read every due row through `webhook_deliveries_due_idx`; the new one also sorts them. A tick lists a
tenant once, in a window of seconds, so 23 ms at 50,000 is not worth an index that every enqueue, claim and outcome
would have to keep. If a deployment's backlogs reach the hundreds of thousands, the third column is the way: a partial
index on `(endpoint_id, next_attempt_at, id)` where the status is `pending` or `failed`, and a listing that reads each
endpoint through it. Without that index the same query is the slowest of the three (569 ms at 200,000).

**At least two deliveries are listed for each endpoint**, where that is more than the 101 a tick needs. With 101 alone, a
tenant with more endpoints behind than that would list only those whose oldest delivery is oldest, and a new event for
another would wait again. And each endpoint would list one row, so one whose claim fails every time would hold its
endpoint's place for good. Listing two puts every endpoint in the tick's shuffle: with 150 behind, a tick starts 100 of
them, a fresh 100 each time. The listing stops at 4,000 rows (two
each for 2,000 endpoints), for the RDS Data API's 1 MiB a response.

Nothing about the claim, the backoff or the turns between tenants changed: two overlapping ticks still start each
delivery once (`packages/kit/src/db/overlap.contract.test.ts`).

The simulated tick runs the same drain. The Simulator's own controls and the static demo have no bound: they attempt
everything due, so nothing there waits for a turn.

## Long lists on the RDS Data API

The same branch, safeinsights/sssb#1350. `recordAuditEventsIn` splits its insert at 200 rows, and shares the splitting
with `enqueueWebhookEventsIn` (`packages/kit/src/db/insert-lots.ts`). A row with every column given is about 290
characters of SQL as the Data API's driver sends it, so 200 are about 57,500 of its 65,536.

The kit's other inserts of a list were read for the same fault. Two had it:

- Revoking every live personal token of a tenant, and an app's revocation of a person's, handed `recordAuditEventsIn`
  1,000 rows at a time, a number set for Postgres's limit on parameters. They now hand it the whole list.
- The replay after a restore added all of a tenant's stale erasures in one insert. It now adds 250 at a time.

The others are bounded well below the limit: the schedules' reconcile inserts 100 rows, and the replay's reopenings are
batches of 25. What is still not split, and at what size it fails, is safeinsights/sssb#1355.
