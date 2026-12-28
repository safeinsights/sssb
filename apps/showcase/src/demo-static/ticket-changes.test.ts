import { expect, test, vi } from 'vitest'
import { applyDemoTicketChanges, type DemoTicket } from './ticket-changes'

test("an edit is dated on the world's clock, which is what the sweep counts a waiting ticket's days from", () => {
    const ticket: DemoTicket = {
        id: 't-1',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        ref: 'NW-1',
        subject: 'Scanner',
        body: '',
        status: 'open',
        assigneeUserId: null,
        createdAt: '2026-11-01T12:00:00.000Z',
    }
    let tickets = [ticket]
    applyDemoTicketChanges(
        tickets,
        {
            ticketId: 't-1',
            orgSlug: 'frontline',
            changes: { status: 'pending' },
            actor: { id: 'person-admin', name: 'Dana Okoye' },
            at: '2027-02-01T12:00:00.000Z',
        },
        {
            setTickets: (next) => (tickets = typeof next === 'function' ? next(tickets) : next),
            recordAudit: vi.fn(),
            notifyMemberOf: vi.fn(),
        },
    )
    expect(tickets).toEqual([{ ...ticket, status: 'pending', updatedAt: '2027-02-01T12:00:00.000Z' }])
})
