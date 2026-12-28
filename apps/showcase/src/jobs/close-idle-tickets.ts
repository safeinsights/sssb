import { sql } from 'kysely'
import { SCHEDULER_AUDIT_ACTOR } from '@sssb/kit/core/audit'
import { zonedDayStart } from '@sssb/kit/core/time-zone'
import { recordAuditEventIn } from '@sssb/kit/db/audit'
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

export const closeIdleTicketsHandler: JobHandler = async (_payload, ctx) => {
    const { db, tenantId, orgId } = ctx
    if (orgId === null) return {}

    // The team's day, YYYY-MM-DD: the world's clock, in the team's zone, else the deployment's, else UTC.
    const now = db.now?.() ?? new Date()
    const timeZone = (await orgTimeZone(db, tenantId, orgId)) ?? ctx.app?.timeZone ?? 'UTC'
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now)
    // A `date` column compares with `today` as it is: .where('due_on', '<', today). A timestamptz compares with the
    // instant a day of the team's begins (null for a day the zone skipped).
    const lastIdleDay = new Date(Date.parse(today) - IDLE_DAYS * DAY_MS).toISOString().slice(0, 10)
    const idleBefore = zonedDayStart(lastIdleDay, timeZone)
    if (idleBefore === null) return {}

    // A batch a transaction, each with its audit rows, until none is left.
    let closed = 0
    let batch: number
    do {
        batch = await db.withTenant(tenantId, async (trx) => {
            const idle = await trx
                .selectFrom('tickets')
                .select('id')
                .where('org_id', '=', orgId)
                .where('status', '=', 'pending')
                .where('updated_at', '<', idleBefore)
                .limit(BATCH)
                .forUpdate()
                .execute()
            if (idle.length === 0) return 0
            const ids = idle.map((ticket) => ticket.id)
            await trx
                .updateTable('tickets')
                .set({ status: 'resolved', updated_at: sql`now()` })
                .where('id', 'in', ids)
                .execute()
            for (const id of ids) {
                await recordAuditEventIn(db, trx, {
                    orgId,
                    actorUserId: SCHEDULER_AUDIT_ACTOR, // the schedule started it, not a person
                    action: 'ticket.updated',
                    subjectType: 'Ticket',
                    subjectId: id,
                })
            }
            return ids.length
        })
        closed += batch
    } while (batch > 0)
    if (closed === 0) return {}

    // `ctx.auth` reads the list in the job's own tenant, so the call names none.
    const org = await orgIdentityForId(db, tenantId, orgId)
    const members = org ? await ctx.auth.listMembers(org.slug) : []
    // `admins` tells the admins and the staff. For the admins alone: members.filter((m) => m.role === 'admin').
    await ctx.notify?.admins({ members, tenantId, orgId, kind: 'tickets.closed', payload: { count: closed } })
    return {}
}
