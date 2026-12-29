---
'@sssb/kit': minor
'@sssb/create': minor
---

### Queue many webhook events in one call

**Kind.** seam

**Action.** optional

**What changed.** `enqueueWebhookEventsIn(db, trx, events)`, from `@sssb/kit/db/webhooks`, queues a list of outbound
webhook events on the caller's transaction, as `recordAuditEventsIn` records a list of audit rows. It reads the tenant
in scope once and the teams' endpoints once, and inserts the deliveries together, so 100 events take the same three
statements as one. A batch of more than 250 deliveries (events times the endpoints that take them), or more than 3 MiB
of payloads, takes one more insert for each further lot, in the same transaction, and one that names more than 1,000
teams one more read for each further 1,000. `enqueueWebhookEventIn` is now a call of it and behaves as before. The
jobs topic of the app guide and `/sssb:new-webhook-event` name it.

**To adopt.** Nothing is required. A job that queues an event for each record it changes hands them over together,
inside the `withTenant` that changes them:

```ts
import { enqueueWebhookEventsIn } from '@sssb/kit/db/webhooks'

await enqueueWebhookEventsIn(
    db,
    trx,
    ids.map((id) => ({ orgId, kind: 'item.archived', payload: { itemId: id } })),
)
```

The scheduled tick still starts at most 100 deliveries, so a large batch goes out over many ticks.

**Now deletable.** A loop that calls `enqueueWebhookEventIn` once for each record of a batch, and a batch limit kept low
because of what that loop cost.
