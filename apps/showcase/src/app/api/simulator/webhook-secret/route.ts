import { isSimulated } from '@sssb/kit/adapters/index'
import { devWebhookSecret } from '@sssb/kit/adapters/fake/service-auth'
import { withPortErrors } from '../../respond'

/**
 * Simulator-mode gate, not a role gate (design invariant): 404s outside simulated mode, first line.
 * Reveals the per-checkout inbound-webhook secret, the cron route's credential, so the operator can
 * hand-POST /api/webhooks/cron as the scheduled tick would. /api/webhooks/jobs refuses it: a build
 * reports its job's end with that job's own token, which /api/simulator/actors/builds hands out
 * (safeinsights/sssb#329). Simulated-mode only — the real secret lives in the environment.
 */
export async function GET(request: Request): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    return withPortErrors(request, async () => Response.json({ secret: devWebhookSecret() }))
}
