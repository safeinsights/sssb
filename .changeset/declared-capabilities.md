---
'@sssb/kit': patch
---

### Notification channels and webhook endpoints an app does not use are hidden

**Kind.** seam

**Action.** optional

**What changed.** Two optional seam exports say what an app uses. `notificationChannels` in
`src/app-config/notifications.ts` lists the channels it delivers notifications on: the preferences grid offers no
other, the fan-out sends on no other, and the Simulator shows its SMS tab only when SMS is listed. `webhookEndpoints` in `src/app-config/webhooks.ts`, when `false`, hides the
webhook endpoints card on the static demo's team page. Without either export nothing changes. The preferences grid also
leaves out the held-erasure notice when the personal-data policy's `notifyDuringHold` is `'none'`, and
`NotificationPrefsSection` takes optional `kinds`, `channels`, `title` and `hint` props.

**To adopt.** If the app sends no SMS, add
`export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email']` to
`src/app-config/notifications.ts` (`NotificationChannel` from `@sssb/kit/core/notifications`). If it offers no webhook
endpoints, add `export const webhookEndpoints = false` to `src/app-config/webhooks.ts`. To group the preferences, render
one `NotificationPrefsSection` per group with its `kinds`, `title` and `hint`.

**Now deletable.** A copy of the notification preferences grid kept only to drop a channel or a kind, and CSS or code
that hides the SMS column or the webhook endpoints card.
