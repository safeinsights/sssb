---
'@sssb/kit': minor
'@sssb/create': minor
---

### The static demo sends a job's webhook event to the job's team, and shows deliveries on the team page

**Kind.** seam

**Action.** required

**What changed.** `useDemoWorld`'s `onJobCompleted` is handed `enqueueWebhook(kind, payload)`, which queues the event
for the endpoints of the job's own team, and does nothing for a job with no team. Until now the only call was
`world.enqueueWebhook`, which sends to the team on screen. The static demo's team page shows the team's webhook
deliveries under its endpoints, for the people who manage the team, unless the webhooks seam exports
`webhookEndpoints = false`. `WebhookDeliveriesCard`'s `onRefresh` is optional: without it the card has no Refresh button.

**To adopt.** Nothing, unless your static demo renders `WebhookDeliveriesCard` itself: remove that, or the team page
shows the deliveries twice. Where `onJobCompleted` (in `src/demo-static/`) sends an event, take `enqueueWebhook` from what it is
handed in place of `world.enqueueWebhook`: `onJobCompleted: (job, { enqueueWebhook }) => enqueueWebhook(kind, payload)`.

**Now deletable.** An outbox that holds a team's events until that team is on screen, and a wrapper around the demo's
frame that shows `WebhookDeliveriesCard` under the team page.
