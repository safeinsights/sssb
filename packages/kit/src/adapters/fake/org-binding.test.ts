import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'

/**
 * The simulated world runs the same org binding as a deployment (safeinsights/sssb#438): the seed binds each seeded
 * org row to the simulated provider's id for it, the fake identity provider reports that id, and the configured port
 * (`simulatedAuth`) gives standing only where the two agree. A row bound to another provider organization, or to
 * none, gives no one standing, whatever the fake's memberships say.
 */
const tmp = makeTestTmpDir('app-org-binding-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

async function setBinding(orgSlug: string, providerOrgId: string | null): Promise<void> {
    const { fakeDb } = await import('./db')
    await fakeDb.ready()
    // As the owner, the way an operator binds a row: a request cannot (migration 0026).
    await fakeDb
        .getDb()
        .updateTable('organizations')
        .set({ provider_org_id: providerOrgId })
        .where('slug', '=', orgSlug)
        .execute()
}

async function bindingOf(orgSlug: string): Promise<string | null> {
    const { fakeDb } = await import('./db')
    await fakeDb.ready()
    const row = await fakeDb
        .getDb()
        .selectFrom('organizations')
        .select('provider_org_id')
        .where('slug', '=', orgSlug)
        .executeTakeFirstOrThrow()
    return row.provider_org_id
}

beforeEach(async () => {
    await setBinding('annex', 'org_sim_annex')
    await setBinding('depot', 'org_sim_depot')
})

describe('the simulated world binds its seeded orgs', () => {
    test("each seeded row is bound to the simulated provider's id for it, which the fake reports", async () => {
        const { devSignIn, fakeAuth } = await import('./auth')
        const { simulatedAuth } = await import('./simulated-auth')
        await devSignIn('fixture-hand')
        expect(await bindingOf('wharf')).toBe('org_sim_wharf')
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ orgSlug: 'depot', providerOrgId: 'org_sim_depot' })
        expect(await simulatedAuth().getCurrentUser()).toMatchObject({ orgSlug: 'depot', role: 'staff' })
    })

    test('a re-seed binds an unbound row and never rebinds a bound one', async () => {
        const { fakeDb } = await import('./db')
        const { seedDb } = await import('../../db/seed')
        const { fakeStorage } = await import('./storage')
        const { fakeEmail } = await import('./email')
        await setBinding('depot', null)
        await setBinding('annex', 'org_operator_chose')
        await seedDb(fakeDb.getDb(), { storage: fakeStorage, email: fakeEmail })
        expect(await bindingOf('depot')).toBe('org_sim_depot')
        expect(await bindingOf('annex')).toBe('org_operator_chose')
    })

    test('a re-seed leaves unbound a row whose id another row holds, and still starts the world', async () => {
        const { fakeDb } = await import('./db')
        const { seedDb } = await import('../../db/seed')
        const { fakeStorage } = await import('./storage')
        const { fakeEmail } = await import('./email')
        // as a world whose seed moved `depot` to another row would hold it
        await setBinding('depot', null)
        await setBinding('annex', 'org_sim_depot')
        await seedDb(fakeDb.getDb(), { storage: fakeStorage, email: fakeEmail })
        expect(await bindingOf('depot')).toBeNull()
        expect(await bindingOf('annex')).toBe('org_sim_depot')
    })
})

describe('a row the fake provider organization is not bound to gives no standing', () => {
    test.each([
        ['bound to another provider organization', 'org_someone_else', 'mismatch'],
        ['unbound', null, 'unbound'],
    ])('a session in a row %s acts in no org, and the refusal is audited', async (_, binding, reason) => {
        const { devSignIn } = await import('./auth')
        const { simulatedAuth } = await import('./simulated-auth')
        const { fakeDb } = await import('./db')
        await devSignIn('fixture-hand')
        await setBinding('depot', binding)
        expect(await simulatedAuth().getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none', restricted: true })
        // and as a credential, in the same row
        expect(await simulatedAuth().getMember('depot', 'fixture-hand')).toBeNull()
        // the switcher leaves it out, and the members are nobody's to mail
        expect((await simulatedAuth().listMyOrgs()).map((org) => org.slug)).not.toContain('depot')
        expect(await simulatedAuth().listMembers('depot')).toEqual([])
        const audited = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('action', '=', 'org.binding-refused')
            .execute()
        expect(audited).toContainEqual({
            actor_user_id: 'fixture-hand',
            detail: { reason, providerOrgId: 'org_sim_depot' },
        })
        // rebound, the person stands there again: the refusal was never a write to the row
        await setBinding('depot', 'org_sim_depot')
        expect(await simulatedAuth().getCurrentUser()).toMatchObject({ orgSlug: 'depot', role: 'staff' })
    })
})
