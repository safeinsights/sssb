import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { resolveAuditActor } from '../core/audit'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthPort, AuthUser, Membership } from '../ports/auth'
import { ForbiddenError } from '../ports/errors'
import { makeTestTmpDir } from '../testing/tmp-dir'

// The names for an org's audit rows (safeinsights/sssb#455): only for a person the team's member list is shown to,
// only for the session's own org, and only from the auth port's list of its current members.
const tmp = makeTestTmpDir('app-audit-actors-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const MEMBER: AuthUser = {
    id: 'fixture-crew',
    name: 'Cy Rigger',
    email: 'cy.rigger@example.test',
    emailVerified: true,
    locale: 'es',
    role: 'member',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}

const DEPOT: Membership[] = [
    { id: 'fixture-lead', name: 'Ada Keeper', email: 'ada.keeper@example.test', role: 'admin', status: 'active' },
    { id: 'fixture-crew', name: 'Cy Rigger', email: 'cy.rigger@example.test', role: 'member', status: 'active' },
]

/** A member list that records which org it was asked for, and is never asked by id. */
function listing(): { auth: Pick<AuthPort, 'listMembers'>; asked: string[] } {
    const asked: string[] = []
    return {
        asked,
        auth: {
            listMembers: async (orgSlug) => {
                asked.push(orgSlug)
                return orgSlug === 'depot' ? DEPOT : []
            },
        },
    }
}

async function depotId(): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenantId = (await tenantIdForSlug(fakeDb, 'harbor'))!
    return (await orgIdForSlug(fakeDb, tenantId, 'depot'))!
}

describe('loadAuditActors', () => {
    test("names the session's own org's members, bound to that org's id", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { loadAuditActors } = await import('./audit-actors')
        const { auth, asked } = listing()
        const actors = await loadAuditActors({ db: fakeDb, auth }, MEMBER)
        expect(asked).toEqual(['depot'])
        expect(actors.orgId).toBe(await depotId())
        expect(resolveAuditActor({ orgId: actors.orgId, actorUserId: 'fixture-lead' }, actors)).toMatchObject({
            label: 'Ada Keeper',
        })
    })

    test('refuses a person who may not read the team, and lists nobody for them', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { loadAuditActors } = await import('./audit-actors')
        const { auth, asked } = listing()
        // Placed in the org with no standing (a fixed org source's default): the team's member list is not theirs.
        const placed: AuthUser = { ...MEMBER, role: 'none' }
        await expect(loadAuditActors({ db: fakeDb, auth }, placed)).rejects.toBeInstanceOf(ForbiddenError)
        // In no org at all.
        await expect(
            loadAuditActors({ db: fakeDb, auth }, { ...MEMBER, orgSlug: '', role: 'none' }),
        ).rejects.toBeInstanceOf(ForbiddenError)
        expect(asked).toEqual([])
    })

    test("a row of another org is never named from the session's org", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { loadAuditActors } = await import('./audit-actors')
        const actors = await loadAuditActors({ db: fakeDb, ...listing() }, MEMBER)
        const tenantId = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const annex = (await orgIdForSlug(fakeDb, tenantId, 'annex'))!
        expect(resolveAuditActor({ orgId: annex, actorUserId: 'fixture-lead' }, actors)).toMatchObject({ label: null })
    })
})
