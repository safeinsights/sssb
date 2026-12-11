import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import { recordSighting } from './people-directory'
import { runWithTenant } from './with-tenant'

/**
 * The people directory's store (migration 0028, safeinsights/sssb#474), on both drivers and in the owner pass:
 * - read isolation both ways, through unfiltered selects under the tenant policy, and none at all with no tenant set;
 * - a row carrying the other tenant's id is refused on INSERT, and so is one naming the other tenant's team under its
 *   own tenant's id (the foreign key is the pair, since a foreign key checks no policy);
 * - the recording's upsert (`INSERT … ON CONFLICT … DO UPDATE` on the person's team) runs as `app_user`, keeps
 *   `first_seen_at`, never moves `last_seen_at` back, and converges on one row per person per team;
 * - `app_user` may UPDATE only what a later sighting changes: never the person, the team, the tenant or the first
 *   sighting; and may not DELETE (the person's erasure deletes through `sssb_erase_person`);
 * - deleting a team (as `app_user`, 0018's grant) deletes its rows;
 * - the CHECKs: no empty id and no id with a `:` (a machine, a `system:` writer, an erased pseudonym), a name of at
 *   most 200 characters, an address shaped like one, and a last sighting no earlier than the first.
 *
 * Its erasure is proved with the eraser's (./personal-data-proofs.ts).
 */
export const peopleDirectoryProofs: RlsProofSuite = async (context) => {
    const { db, appDb, expect, alphaTenantId, demoTenantId } = context
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const [alphaOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `dir-a-${stamp}`, name: 'Directory Org A' })
        .returning('id')
        .execute()
    const [demoOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: demoTenantId, slug: `dir-d-${stamp}`, name: 'Directory Org D' })
        .returning('id')
        .execute()
    const row = (tenantId: string, orgId: string, userId: string, name: string) => ({
        tenant_id: tenantId,
        org_id: orgId,
        user_id: userId,
        provider_org_id: null,
        name,
        email: `${userId}@example.test`,
    })
    await db
        .insertInto('people_directory')
        .values([
            row(alphaTenantId, alphaOrg!.id, `dir-alpha-${stamp}`, 'Ada'),
            row(demoTenantId, demoOrg!.id, `dir-demo-${stamp}`, 'Gale'),
        ])
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaRows = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('people_directory').selectAll().execute(),
    )
    expect(alphaRows.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaRows.some((r) => r.user_id === `dir-alpha-${stamp}`)).toBe(true)
    const demoRows = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('people_directory').selectAll().execute(),
    )
    expect(demoRows.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoRows.some((r) => r.user_id === `dir-demo-${stamp}`)).toBe(true)
    // With no tenant set, app_user sees nothing at all (NULLIF in the policy: zero rows, never a cast error).
    const unscoped = await appDb.transaction().execute(async (trx) => {
        await sql`SELECT set_config('role', 'app_user', true)`.execute(trx)
        return trx.selectFrom('people_directory').select('id').execute()
    })
    expect(unscoped.length).toBe(0)

    // write isolation: an INSERT carrying the other tenant's id is refused by WITH CHECK
    const smuggled = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('people_directory')
                .values(row(demoTenantId, demoOrg!.id, `dir-smuggled-${stamp}`, 'Mallory'))
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggled)).toBe(true)
    // nor one naming the other tenant's team under its own tenant's id: the foreign key is the pair
    const foreignTeam = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('people_directory')
                .values(row(alphaTenantId, demoOrg!.id, `dir-foreign-${stamp}`, 'Mallory'))
                .execute(),
        ),
    )
    expect(/people_directory_org_fk/.test(foreignTeam)).toBe(true)
    // an UPDATE reaches only what a later sighting changes: never the tenant, the team, the person or the first sighting
    for (const set of [
        { tenant_id: demoTenantId },
        { org_id: demoOrg!.id },
        { user_id: `dir-other-${stamp}` },
        { first_seen_at: '2020-01-01T00:00:00.000Z' },
    ]) {
        const refused = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx.updateTable('people_directory').set(set).where('user_id', '=', `dir-alpha-${stamp}`).execute(),
            ),
        )
        expect(`${Object.keys(set)[0]}: ${/permission denied/.test(refused)}`).toBe(`${Object.keys(set)[0]}: true`)
    }

    // the recording's upsert, as app_user: one row per person per team, `first_seen_at` kept, the name, address and
    // binding replaced, the last sighting never moved back
    const upsert = (name: string, email: string | null, at: string) =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('people_directory')
                .values({
                    tenant_id: alphaTenantId,
                    org_id: alphaOrg!.id,
                    user_id: `dir-upsert-${stamp}`,
                    provider_org_id: null,
                    name,
                    email,
                    first_seen_at: at,
                    last_seen_at: at,
                })
                .onConflict((oc) =>
                    oc.columns(['tenant_id', 'org_id', 'user_id']).doUpdateSet((eb) => ({
                        name: eb.ref('excluded.name'),
                        email: eb.ref('excluded.email'),
                        provider_org_id: eb.ref('excluded.provider_org_id'),
                        // Never back: a clock behind the stored sighting must not fail the row's CHECK for good.
                        last_seen_at: sql<Date>`GREATEST(people_directory.last_seen_at, excluded.last_seen_at)`,
                    })),
                )
                .execute(),
        )
    await upsert('Ada Lovelace', 'ada@example.test', '2026-12-01T10:00:00.000Z')
    await upsert('Ada King', null, '2026-12-02T10:00:00.000Z')
    // a sighting stamped before the first (a clock behind): still recorded, the last sighting kept where it was
    await upsert('Ada King', null, '2026-11-30T10:00:00.000Z')
    const upserted = await db
        .selectFrom('people_directory')
        .selectAll()
        .where('user_id', '=', `dir-upsert-${stamp}`)
        .execute()
    expect(upserted.length).toBe(1)
    expect(upserted[0]!.name).toBe('Ada King')
    expect(upserted[0]!.email).toBe(null)
    expect(new Date(upserted[0]!.first_seen_at).toISOString()).toBe('2026-12-01T10:00:00.000Z')
    expect(new Date(upserted[0]!.last_seen_at).toISOString()).toBe('2026-12-02T10:00:00.000Z')

    // no DELETE for app_user: only the eraser removes a row
    const deleted = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx.deleteFrom('people_directory').where('user_id', '=', `dir-alpha-${stamp}`).execute(),
        ),
    )
    expect(/permission denied/.test(deleted)).toBe(true)

    // deleting a team deletes its rows (the cascade runs as the table's owner, whatever the policy)
    const [goneOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `dir-gone-${stamp}`, name: 'Gone' })
        .returning('id')
        .execute()
    await db
        .insertInto('people_directory')
        .values(row(alphaTenantId, goneOrg!.id, `dir-gone-${stamp}`, 'Gone'))
        .execute()
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('organizations').where('id', '=', goneOrg!.id).execute(),
    )
    const cascaded = await db.selectFrom('people_directory').select('id').where('org_id', '=', goneOrg!.id).execute()
    expect(cascaded.length).toBe(0)

    // the recording's own statement (./people-directory.ts), through the port as app_user: its casts, its erasure guard,
    // and its deadline hold on this driver (the timeout it sets for its own transaction is not observable from here)
    await proveRecordSighting(context, alphaOrg!.id, stamp)

    // the CHECKs, whoever writes
    await proveChecks(context, alphaOrg!.id, stamp)
}

async function proveChecks({ db, expect, alphaTenantId }: RlsProofContext, orgId: string, stamp: string) {
    const insert = (values: Record<string, unknown>) =>
        thrown(() =>
            db
                .insertInto('people_directory')
                .values({
                    tenant_id: alphaTenantId,
                    org_id: orgId,
                    user_id: `dir-check-${stamp}-${randomUUID().slice(0, 8)}`,
                    ...values,
                })
                .execute(),
        )
    for (const userId of ['', 'system:scheduler', 'erased:6f1c2a90-0000-4000-8000-000000000000', 'service-key:k1']) {
        expect(/people_directory_user_check/.test(await insert({ user_id: userId }))).toBe(true)
    }
    expect(/people_directory_name_check/.test(await insert({ name: 'x'.repeat(201) }))).toBe(true)
    expect(/people_directory_name_check/.test(await insert({ name: '' }))).toBe(true)
    expect(await insert({ name: 'x'.repeat(200) })).toBe('')
    expect(/people_directory_email_check/.test(await insert({ email: 'not an address' }))).toBe(true)
    expect(
        /people_directory_seen_check/.test(
            await insert({ first_seen_at: '2026-12-02T00:00:00.000Z', last_seen_at: '2026-12-01T00:00:00.000Z' }),
        ),
    ).toBe(true)
    const twice = `dir-twice-${stamp}`
    expect(await insert({ user_id: twice })).toBe('')
    expect(/people_directory_person_unique/.test(await insert({ user_id: twice }))).toBe(true)
}

async function proveRecordSighting(
    { db, dbPort, expect, alphaTenantId }: RlsProofContext,
    orgId: string,
    stamp: string,
) {
    const userId = `dir-recorded-${stamp}`
    const sighting = (name: string) => ({
        tenantId: alphaTenantId,
        orgId,
        userId,
        providerOrgId: `org_bound_${stamp}`,
        name,
        email: `${userId}@example.test`,
    })
    const later = () => new Date(Date.now() + 60_000)
    expect(await recordSighting(dbPort, sighting('First'), later())).toBe(true)
    expect(await recordSighting(dbPort, sighting('Second'), later())).toBe(true)
    // past its deadline: nothing
    expect(await recordSighting(dbPort, sighting('Stale'), new Date(Date.now() - 1_000))).toBe(false)
    // while an erasure of the person runs: nothing
    const [erasure] = await db
        .insertInto('personal_data_requests')
        .values({
            tenant_id: alphaTenantId,
            kind: 'erase',
            state: 'running',
            subject_user_id: userId,
            subject_emails: [`${userId}@example.test`],
            requested_by: userId,
        })
        .returning('id')
        .execute()
    expect(await recordSighting(dbPort, sighting('During'), later())).toBe(false)
    await db.updateTable('personal_data_requests').set({ state: 'cancelled' }).where('id', '=', erasure!.id).execute()
    const recorded = await db
        .selectFrom('people_directory')
        .select(['name', 'provider_org_id'])
        .where('user_id', '=', userId)
        .execute()
    expect(JSON.stringify(recorded)).toBe(JSON.stringify([{ name: 'Second', provider_org_id: `org_bound_${stamp}` }]))
}

async function thrown(work: () => Promise<unknown>): Promise<string> {
    try {
        await work()
        return ''
    } catch (error) {
        return String(error instanceof Error ? error.message : error)
    }
}
