import { scheduledTickResponse } from '@sssb/kit/server-lib/scheduled-tick'
import { withWebhookSecret } from '../respond'

/**
 * The scheduled-work tick. Real world: an EventBridge rule POSTs here on a fixed cadence
 * with the shared secret in `x-sssb-webhook-secret` (cutover row `scheduled-tick`) — the inbound
 * webhook-secret seam, so it ships in real builds and is exempt from the per-actor authorize() scan by
 * that shared-secret precedent. The runner hands no CodeBuild build the secret: /api/webhooks/jobs takes a
 * per-job token derived from it instead, and refuses the secret (safeinsights/sssb#329). The body is ignored; the tick
 * wakes the database and drains due schedules, job retries, webhook deliveries and personal-data requests, which is
 * SSSB's `scheduledTickResponse` (the starter carries the same route over the same function): 200 with what it did, or
 * 503 with `Retry-After` for a tick the scheduler should run again. In a simulated world "now" is the Simulator's world
 * clock.
 */
export const POST = withWebhookSecret(() => scheduledTickResponse())
