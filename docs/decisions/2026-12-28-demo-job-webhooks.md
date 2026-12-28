# The static demo's webhooks: a job's own emission, and the deliveries card

2026-12-28 · `feat/demo-job-webhooks` · safeinsights/sssb#1336, safeinsights/sssb#1337

- **`DemoJobEffects.enqueueWebhook` takes no team.** It is bound to the job's tenant and team, so a callback cannot name
  the wrong one. For a job with no team it does nothing: the demo's endpoints are each a team's. A job that acts across
  teams has no event to send from it until an app asks for one.
- **`DemoShell` renders the deliveries card itself**, beside the endpoints card and under the same switch and the same
  `canManage`, as the server's team page does. With the emission it costs each demo 1,976 bytes (measured 2026-12-28: showcase 1,239,507
  to 1,241,483 of 1,260,000; generated app 1,044,003 to 1,045,979 of 1,070,000), so it is offered to every app that
  offers endpoints, one with no event kinds of its own included: `job.status_changed` still reaches them.
- **No Refresh and no paging in the demo.** The list is the world's own, whole and live, so `onRefresh` became optional
  on `WebhookDeliveriesCard` rather than the demo showing a button that does nothing. The server's page is unchanged.
