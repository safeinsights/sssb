import { SCHEDULER_AUDIT_ACTOR } from '@sssb/kit/core/audit'
import type { DemoCompletedJob, DemoJobEffects } from '@sssb/kit/demo-static/contracts'
import type { Dispatch, SetStateAction } from 'react'
import type { DemoTicket } from './ticket-changes'

const IDLE_DAYS = 30
const DAY_MS = 86_400_000

/**
 * The static demo's twin of the nightly sweep (`closeIdleTicketsHandler`, ../jobs/close-idle-tickets.ts): once a
 * `close-idle-tickets` job completes, its team's tickets that have waited on their customer for 30 days are resolved,
 * each on the audit trail as the scheduler's, and the team's admins and staff are told how many. The composition root
 * calls it from `useDemoWorld`'s `onJobCompleted`, for any job. A day here is UTC's: this world keeps no team's time zone.
 */
export function closeIdleDemoTickets(
    job: DemoCompletedJob,
    tickets: readonly DemoTicket[],
    setTickets: Dispatch<SetStateAction<DemoTicket[]>>,
    { logAudit, notifyAdminsOf }: Pick<DemoJobEffects, 'logAudit' | 'notifyAdminsOf'>,
): void {
    const { tenantSlug, orgSlug, at } = job
    if (job.kind !== 'close-idle-tickets' || orgSlug === null) return
    const idleBefore = Date.parse(at.slice(0, 10)) - IDLE_DAYS * DAY_MS
    const idle = tickets.filter(
        (ticket) =>
            ticket.tenantSlug === tenantSlug &&
            ticket.orgSlug === orgSlug &&
            ticket.status === 'pending' &&
            Date.parse(ticket.updatedAt ?? ticket.createdAt) < idleBefore,
    )
    if (idle.length === 0) return
    const ids = new Set(idle.map((ticket) => ticket.id))
    setTickets((prev) =>
        prev.map((ticket) => (ids.has(ticket.id) ? { ...ticket, status: 'resolved', updatedAt: at } : ticket)),
    )
    for (const id of ids)
        logAudit('ticket.updated', 'Ticket', id, { actorUserId: SCHEDULER_AUDIT_ACTOR, tenantSlug, orgSlug })
    notifyAdminsOf(orgSlug, 'tickets.closed', { count: ids.size })
}
