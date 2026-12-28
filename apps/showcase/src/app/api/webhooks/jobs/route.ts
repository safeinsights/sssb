import { auth, db } from '@sssb/kit/adapters/index'
import { recordWebhookCompletion } from '@sssb/kit/db/jobs'
import { notifyJobTerminal } from '@sssb/kit/server-lib/notify'
import { makeNotifyDeps } from '@sssb/kit/server-lib/notify-deps'
import { withWebhookSecret } from '@sssb/kit/service-auth/webhook'
import { isUuid, mapPortErrors, readJsonObject } from '../../respond'

/**
 * Inbound job-completion webhook (real: the CodeBuild build's final POST). Hand-rolled payload guard
 * — no zod, validation stays explicit at this trust boundary. Idempotent by construction: a
 * redelivery of an already-terminal job returns 200 with `idempotent: true` rather than erroring;
 * an unknown job is a 404 (NotFoundError → mapPortErrors); a genuinely illegal transition is a 409.
 * Auth is the build's per-job completion token (the runner's `JOB_COMPLETION_TOKEN`), checked by SSSB's
 * `withWebhookSecret(…, { jobCompletion: true })` before this handler runs, never the shared secret, which the cron
 * route takes and the runner hands no build. The token names the one job its build was started for: a body naming any other job,
 * in this tenant or another, or none, is refused there with the same opaque 401 as a wrong token
 * (safeinsights/sssb#329). Port errors are mapped inside it by mapPortErrors, as the app's own webhook guard does: no cross-site guard, since a build sends no session cookie.
 */
export const POST = withWebhookSecret(
    (request) =>
        mapPortErrors(async () => {
            const invalid = () => Response.json({ error: 'invalid-payload' }, { status: 400 })
            const { jobId, tenantId, status, resultKey, error } = await readJsonObject(request)
            if (typeof jobId !== 'string' || typeof tenantId !== 'string') return invalid()
            if (status !== 'completed' && status !== 'failed') return invalid()
            if (resultKey !== undefined && typeof resultKey !== 'string') return invalid()
            if (error !== undefined && typeof error !== 'string') return invalid()
            // Cheap pre-DB reject: a resultKey must at least sit in the named tenant's namespace. The org
            // half of the check lives in recordWebhookCompletion, where the job row is the authority.
            if (resultKey !== undefined && !resultKey.startsWith(`exports/${tenantId}/`)) return invalid()

            // An id that cannot be a row names no job: the 404 the sender reads as "unknown job" and does not
            // retry, where the uuid cast inside the query was a 500 it would retry.
            if (!isUuid(jobId) || !isUuid(tenantId)) return Response.json({ error: 'not found' }, { status: 404 })

            const outcome = await recordWebhookCompletion(db, { tenantId, jobId, status, resultKey, error })
            if (outcome === 'invalid-result-key') return invalid()
            // Notification fan-out: notify the job's org's admins and staff on a REAL terminal transition (not an
            // idempotent redelivery — that already notified). The seam filters to user-facing kinds and resolves
            // the org itself. After-commit, beside the status write.
            if (outcome === 'applied') {
                await notifyJobTerminal(await makeNotifyDeps(), auth, { tenantId, jobId, status })
            }
            return Response.json({ ok: true, idempotent: outcome === 'idempotent' })
        }),
    { jobCompletion: true },
)
