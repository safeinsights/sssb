import { describe, expect, test, vi } from 'vitest'
import { closeIdleDemoTickets } from './close-idle-tickets'
import type { DemoTicket } from './ticket-changes'

const JOB = {
    kind: 'close-idle-tickets',
    jobId: 'job-1',
    tenantSlug: 'northwind',
    orgSlug: 'frontline',
    requestedBy: null,
    at: '2026-12-28T09:00:00.400Z',
}
const ticket = (id: string, over: Partial<DemoTicket> = {}): DemoTicket => ({
    id,
    tenantSlug: 'northwind',
    orgSlug: 'frontline',
    ref: id,
    subject: 'Waiting on the customer',
    body: '',
    status: 'pending',
    assigneeUserId: null,
    createdAt: '2026-11-01T12:00:00.000Z',
    ...over,
})

/** Runs the twin for `job` over `tickets`: the tickets after it, and what it recorded and told. */
function sweep(tickets: DemoTicket[], job: typeof JOB = JOB) {
    let after = tickets
    const effects = { logAudit: vi.fn(), notifyAdminsOf: vi.fn() }
    closeIdleDemoTickets(job, tickets, (next) => (after = typeof next === 'function' ? next(after) : next), effects)
    return { resolved: after.filter((t) => t.status === 'resolved').map((t) => t.id), ...effects }
}

describe("the static demo's nightly sweep", () => {
    test("resolves its team's tickets idle for 30 days, as the scheduler, and tells its managers how many", () => {
        const { resolved, logAudit, notifyAdminsOf } = sweep([
            ticket('idle'),
            ticket('idle-too', { createdAt: '2026-11-27T23:59:00.000Z' }),
            ticket('recent', { createdAt: '2026-11-28T00:01:00.000Z' }),
            ticket('touched', { updatedAt: '2026-12-20T12:00:00.000Z' }),
            ticket('open', { status: 'open' }),
            ticket('other-team', { orgSlug: 'platform' }),
            ticket('other-tenant', { tenantSlug: 'elsewhere' }),
        ])
        expect(resolved).toEqual(['idle', 'idle-too'])
        expect(logAudit.mock.calls).toEqual(
            ['idle', 'idle-too'].map((id) => [
                'ticket.updated',
                'Ticket',
                id,
                { actorUserId: 'system:scheduler', tenantSlug: 'northwind', orgSlug: 'frontline' },
            ]),
        )
        expect(notifyAdminsOf).toHaveBeenCalledExactlyOnceWith('frontline', 'tickets.closed', { count: 2 })
    })

    test('does nothing for another kind of job, and tells nobody when nothing was idle', () => {
        for (const run of [sweep([ticket('idle')], { ...JOB, kind: 'export-tickets' }), sweep([])]) {
            expect(run.resolved).toEqual([])
            expect(run.logAudit).not.toHaveBeenCalled()
            expect(run.notifyAdminsOf).not.toHaveBeenCalled()
        }
    })
})
