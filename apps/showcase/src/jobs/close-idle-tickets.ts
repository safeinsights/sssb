import { SCHEDULER_AUDIT_ACTOR } from '@sssb/kit/core/audit'
import { zonedDayStart } from '@sssb/kit/core/time-zone'
import { recordAuditEventsIn } from '@sssb/kit/db/audit'
import { orgIdentityForId } from '@sssb/kit/db/org-lookup'
import { orgTimeZone } from '@sssb/kit/db/org-time-zone'
import type { JobHandler } from '@sssb/kit/ports/jobs'

/**
 * The desk's nightly sweep: a ticket that has waited on its customer for 30 of the team's days, untouched, is resolved,
 * and the team's managers are told how many were. Every team's schedule starts it (`teamSchedules` in
 * ../app-config/job-settings.ts); no route does.
 *
 * THE APP GUIDE PRINTS THIS FILE (packages/kit/src/guide/jobs.md), less its doc comments, as the sweep an app copies:
 * tests/docs/guide-snippets.test.ts fails when the two differ, so change both.
 */

const IDLE_DAYS = 30
const DAY_MS = 86_400_000
const BATCH = 100
const MAX_BATCHES = 20

export const closeIdleTicketsHandler: JobHandler = async (_payload, ctx) => {
    const { db, tenantId, orgId } = ctx
    if (orgId === null) return {}

    // The team's day, YYYY-MM-DD: the world's clock, in the team's zone, else the deployment's, else UTC.
    const now = db.now?.() ?? new Date()
    // `ctx.app` is `never`, and this line a type error, until src/app-config/server.ts exports `appContext = { timeZone }`.
    const timeZone = (await orgTimeZone(db, tenantId, orgId)) ?? ctx.app?.timeZone ?? 'UTC'
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now)
    // A `date` column compares with `today` as it is: .where('due_on', '<', today). A timestamptz compares with the
    // instant a day of the team's begins (null for a day the zone skipped).
    const lastIdleDay = new Date(Date.parse(today) - IDLE_DAYS * DAY_MS).toISOString().slice(0, 10)
    const idleBefore = zonedDayStart(lastIdleDay, timeZone)
    if (idleBefore === null) return {}

    // Who to tell, read before anything changes: if the identity provider does not answer, the run fails with the
    // tickets as they were, and the next one finds them. `ctx.auth` reads the job's own tenant, so the call names none.
    const org = await orgIdentityForId(db, tenantId, orgId)
    if (!org) return {}
    const members = await ctx.auth.listMembers(org.slug)

    // A batch a transaction, with its audit rows, and only so many a run: the rest is the next night's.
    let closed = 0
    try {
        for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
            const ids = await db.withTenant(tenantId, async (trx) => {
                // Locked, so a ticket someone is changing meanwhile is judged as they leave it.
                const idle = await trx
                    .selectFrom('tickets')
                    .select('id')
                    .where('org_id', '=', orgId)
                    .where('status', '=', 'pending')
                    .where('updated_at', '<', idleBefore)
                    .limit(BATCH)
                    .forUpdate()
                    .execute()
                const found = idle.map((ticket) => ticket.id)
                if (found.length === 0) return found
                await trx
                    .updateTable('tickets')
                    // The clock `idleBefore` was read from. SQL's `now()` stays on real time, wherever the world's is.
                    .set({ status: 'resolved', updated_at: now.toISOString() })
                    .where('id', 'in', found)
                    .execute()
                const rows = found.map((id) => ({
                    orgId,
                    actorUserId: SCHEDULER_AUDIT_ACTOR, // the schedule started it, not a person
                    action: 'ticket.updated' as const,
                    subjectType: 'Ticket' as const,
                    subjectId: id,
                }))
                await recordAuditEventsIn(db, trx, rows)
                return found
            })
            if (ids.length === 0) break
            closed += ids.length
        }
    } finally {
        // Told what was closed even where a later batch failed, since the next run cannot count it. `admins` tells the
        // admins and the staff. For the admins alone: members.filter((m) => m.role === 'admin').
        if (closed > 0) {
            await ctx.notify?.admins({
                members,
                tenantId,
                orgId,
                kind: 'tickets.closed',
                payload: { count: closed },
            })
        }
    }
    return {}
}
