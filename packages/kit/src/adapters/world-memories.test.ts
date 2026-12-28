import { staffOrgSlug } from '@sssb/app-config/abilities'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import { forgetProcessState } from '../core/process-state'
import { makeTestTmpDir } from '../testing/tmp-dir'

// What the auth port and the token verifier remember about a world, when the Simulator replaces it
// (safeinsights/sssb#1260): a session resolved before a reset writes nothing in the next world, and a refusal audited
// after a snapshot was taken is audited again once that snapshot is restored. A real world, reset and restored.

const tmp = makeTestTmpDir('app-world-memories-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(async () => {
    const { closeFakeDb } = await import('./fake/db')
    await closeFakeDb()
    delete process.env['APP_DATA_DIR']
})

// The token verifier reaches the registry, which is server-only.
vi.mock('server-only', () => ({}))

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

beforeEach(async () => {
    forgetProcessState()
    cookieStore.clear()
    vi.restoreAllMocks()
})

async function count(action: string): Promise<number> {
    const { fakeDb } = await import('./fake/db')
    const rows = await fakeDb.getDb().selectFrom('audit_events').select('id').where('action', '=', action).execute()
    return rows.length
}

async function depot(): Promise<{ tenantId: string; orgId: string }> {
    const { fakeDb } = await import('./fake/db')
    const tenantId = (await tenantIdForSlug(fakeDb, 'harbor'))!
    return { tenantId, orgId: (await orgIdForSlug(fakeDb, tenantId, 'depot'))! }
}

describe('a session resolved before the world was replaced', () => {
    it('is not recorded in the new world, fails nothing there, and is recorded by the next request', async () => {
        const { fakeDb } = await import('./fake/db')
        const { resetWorld } = await import('./fake/simulator-admin')
        const { fakeAuth, fakeIdentitySource } = await import('./fake/auth')
        const { signInAsWorldControl } = await import('./fake/world-sign-in')
        const { authSettings } = await import('./auth-tenancy')
        const { configuredAuth } = await import('./configured-auth')
        const { orgRowsOf } = await import('./org-rows')
        const { peopleDirectoryOf } = await import('./people-directory')
        const { signInAuditOf } = await import('./sign-in-audit')
        await fakeDb.ready()
        await signInAsWorldControl('fixture-crew')

        // The second-factor rule is asked between the session's resolution and its sighting: reset the world there.
        let reset = false
        const port = configuredAuth(
            fakeAuth,
            { ...authSettings(), secondFactor: { kind: 'some', orgs: [], roles: [], people: true } },
            fakeIdentitySource,
            staffOrgSlug,
            orgRowsOf(fakeDb),
            async () => {
                if (!reset) {
                    reset = true
                    await resetWorld()
                }
                return false
            },
            peopleDirectoryOf(fakeDb),
            signInAuditOf(fakeDb),
        )
        const failed = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const sightings = async () =>
            (await fakeDb.getDb().selectFrom('people_directory').select('user_id').execute()).filter(
                (row) => row.user_id === 'fixture-crew',
            ).length

        await port.requireUser()
        expect(reset).toBe(true)
        expect(failed).not.toHaveBeenCalled()
        expect(await count('sign-in.succeeded')).toBe(0)
        expect(await sightings()).toBe(0)

        // Nothing holds the person back: the next request is the new world's, and is recorded in it.
        await port.requireUser()
        expect(await count('sign-in.succeeded')).toBe(1)
        expect(await sightings()).toBe(1)
    })
})

describe('a refusal audited after a snapshot was taken', () => {
    it('is audited again for a refused token once the snapshot is restored', async () => {
        const { fakeDb } = await import('./fake/db')
        const { saveSnapshot, restoreSnapshot } = await import('./fake/simulator-admin')
        const { issuePersonalToken, personalTokens, revokeOwnPersonalToken } =
            await import('../server-lib/personal-tokens')
        await fakeDb.ready()
        const { tenantId, orgId } = await depot()
        const { token, row } = await issuePersonalToken({
            tenantId,
            orgId,
            userId: 'fixture-crew',
            label: 'laptop',
            expiresAt: null,
        })
        await revokeOwnPersonalToken({ tenantId, userId: 'fixture-crew', id: row.id })
        await saveSnapshot('refused-token')
        expect(await personalTokens.verify(token)).toBe(null)
        expect(await count('sign-in.failed')).toBe(1)

        await restoreSnapshot('refused-token')
        expect(await count('sign-in.failed')).toBe(0)
        expect(await personalTokens.verify(token)).toBe(null)
        expect(await count('sign-in.failed')).toBe(1)
    })

    it('is audited again for a refused org binding once the snapshot is restored', async () => {
        const { fakeDb } = await import('./fake/db')
        const { saveSnapshot, restoreSnapshot } = await import('./fake/simulator-admin')
        const { simulatedAuth } = await import('./fake/simulated-auth')
        const { signInAsWorldControl } = await import('./fake/world-sign-in')
        await fakeDb.ready()
        const { orgId } = await depot()
        await fakeDb
            .getDb()
            .updateTable('organizations')
            .set({ provider_org_id: 'org_other' })
            .where('id', '=', orgId)
            .execute()
        await signInAsWorldControl('fixture-hand')
        await saveSnapshot('refused-binding')
        const before = await count('org.binding-refused')

        expect(await simulatedAuth().getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none' })
        expect(await count('org.binding-refused')).toBe(before + 1)

        await restoreSnapshot('refused-binding')
        expect(await count('org.binding-refused')).toBe(before)
        await simulatedAuth().getCurrentUser()
        expect(await count('org.binding-refused')).toBe(before + 1)
    })
})
