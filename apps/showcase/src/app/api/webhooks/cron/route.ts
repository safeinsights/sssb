import { runScheduledTick } from '@sssb/kit/server-lib/scheduled-tick'
import { withWebhookSecret } from '../respond'

/**
 * The scheduled-work tick. Real world: an EventBridge rule POSTs here on a fixed cadence
 * with the shared secret in `x-sssb-webhook-secret` (cutover row `scheduled-tick`) — the inbound
 * webhook-secret seam, so it ships in real builds and is exempt from the per-actor authorize() scan by
 * that shared-secret precedent. The runner hands no CodeBuild build the secret: /api/webhooks/jobs takes a
 * per-job token derived from it instead, and refuses the secret (safeinsights/sssb#329). The body is ignored; the tick just
 * drains due schedules and due webhook deliveries, which is SSSB's `runScheduledTick` (the starter carries the
 * same route over the same function). In a simulated world "now" is the Simulator's world clock.
 */
export const POST = withWebhookSecret(async () => Response.json({ ok: true, ...(await runScheduledTick()) }))
