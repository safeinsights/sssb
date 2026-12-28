import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { DbPort } from '@sssb/kit/ports/db'
import type { NotifyDeps } from '@sssb/kit/server-lib/notify'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import { runFanOut } from '@sssb/kit/testing'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { applyTicketChanges } from './ticket-changes'

/**
 * Assigning a ticket tells its assignee, from the edit to the bell and the mail: SSSB's real fan-out over the simulated
 * database, with the app's own kind, channels and copy. The two modules that reach the server's adapters are stood in
 * for: who is on the team is the simulated identity provider's answer, and the notify dependencies are `runFanOut`'s.
 */
const server = vi.hoisted(() => ({ deps: undefined as NotifyDeps | undefined }))
vi.mock('@sssb/kit/adapters/index', async () => ({
    auth: (await import('@sssb/kit/adapters/fake/auth')).fakeAuth,
}))
vi.mock('@sssb/kit/server-lib/notify-deps', () => ({ makeNotifyDeps: async () => server.deps }))

const tmp = makeTestTmpDir('app-ticket-changes-')
let db: DbPort
beforeAll(async () => {
    process.env.APP_DATA_DIR = tmp
    db = (await import('@sssb/kit/adapters/fake/db')).fakeDb
    await db.ready()
}, 60_000)
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

/** Dana, the desk's admin, hands a new ticket to someone: the ticket, and what the edit's fan-out did. */
async function assignTo(assigneeUserId: string) {
    const { ticketForOrg } = await import('./db/tickets')
    const tenantId = (await tenantIdForSlug(db, 'northwind'))!
    const orgId = (await orgIdForSlug(db, tenantId, 'frontline'))!
    const { id } = await db
        .getDb()
        .insertInto('tickets')
        .values({ tenant_id: tenantId, org_id: orgId, ref: `ASSIGN-${assigneeUserId}`, subject: 'Scanner', body: '' })
        .returning('id')
        .executeTakeFirstOrThrow()
    const ticket = (await ticketForOrg(db, tenantId, orgId, id))!
    const told = await runFanOut({ db }, async ({ deps }) => {
        server.deps = deps
        await applyTicketChanges(db, {
            tenantId,
            orgId,
            orgSlug: 'frontline',
            ticket,
            changes: { assigneeUserId },
            actor: { id: 'person-admin', name: 'Dana Okoye' },
        })
    })
    return { ticket, ...told }
}

test('assigning a ticket tells its assignee in the bell and by email', async () => {
    const { ticket, notices, mail } = await assignTo('person-staff')
    expect(notices).toEqual([
        expect.objectContaining({
            recipientUserId: 'person-staff',
            kind: 'ticket.assigned',
            payload: { ticketId: ticket.id, ref: ticket.ref, subject: 'Scanner', assignedByName: 'Dana Okoye' },
        }),
    ])
    expect(mail).toEqual([
        expect.objectContaining({ to: 'sam.rivera@example.test', subject: expect.stringContaining(ticket.ref) }),
    ])
})

test('taking a ticket yourself tells nobody', async () => {
    expect(await assignTo('person-admin')).toMatchObject({ notices: [], mail: [], sms: [] })
})
