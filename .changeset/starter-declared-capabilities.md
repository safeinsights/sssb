---
'@sssb/create': patch
---

### The generated app declares no SMS and no webhook endpoints

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's `src/app-config/notifications.ts` exports
`notificationChannels = ['in_app', 'email']`, and its `src/app-config/webhooks.ts` exports `webhookEndpoints = false`,
so its static demo no longer offers SMS preferences or a webhook endpoints card, which its server never had, and its
Simulator has no Messages tab: `tests/e2e/simulator.spec.ts` now expects none.

**To adopt.** Add the two exports as the seam-change entry describes, unless the app sends SMS or offers endpoints.
With `notificationChannels` set without SMS, a Simulator spec that expects the `simulator-tab-messages` tab expects
none instead.
