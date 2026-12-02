import type { AppSeedContext, AppSeedRows } from '@sssb/kit/seed/contracts'
import { people } from '../../seed'

/**
 * The fixture's PRODUCT-ROW SEEDER (the optional half of the seed seam, @sssb/kit/seed/contracts): a few dockets, stamps
 * and watches, run by the framework's seeder after its own tables are in place.
 *
 * The property these rows carry: the conformance suite's `personal-data` check erases each seed person on a seeded
 * throwaway database and proves the inventory (../personal-data.ts) left nothing of them, so every table the inventory
 * lists needs rows that name seed people, or the check would prove nothing about it. Every person but the steward (who
 * keeps the erasure of a person with no app rows covered) has some, the lakeside one too:
 *
 * - `dockets`, created by `fixture-lead`, `fixture-hand`, `fixture-crew` and `fixture-limited`;
 * - `docket_stamps`, kept evidence, each stamping SOMEONE ELSE's docket (so erasing the stamper leaves the docket's
 *   creator alone, and the other way round), with a remark and, once, its markup;
 * - `docket_watches`, deleted with the watcher, each on someone else's docket.
 *
 * No body or remark names a person: free text the inventory does not erase would be a trace the check reports.
 *
 * Idempotent: a world with any docket is left alone (the fake database seeds on every boot).
 */

const DOCKETS = [
    {
        key: 'lines',
        tenant: 'harbor',
        org: 'depot',
        by: 'fixture-lead',
        label: 'Mooring lines',
        body: 'Replace the bow lines before the spring tide.',
    },
    {
        key: 'crane',
        tenant: 'harbor',
        org: 'annex',
        by: 'fixture-hand',
        label: 'Crane inspection',
        body: 'Annual load test on the gantry crane.',
    },
    {
        key: 'bollards',
        tenant: 'harbor',
        org: 'depot',
        by: 'fixture-crew',
        label: 'Bollard paint',
        body: 'Two coats on the east quay bollards.',
    },
    {
        key: 'ledger',
        tenant: 'lakeside',
        org: 'wharf',
        by: 'fixture-limited',
        label: 'Ledger count',
        body: 'Count the timber stacked on the wharf.',
    },
] as const

const STAMPS = [
    { docket: 'lines', by: 'fixture-hand', remark: 'Lines checked', html: '<p>Lines checked</p>' },
    { docket: 'crane', by: 'fixture-lead', remark: 'Signed off', html: null },
    { docket: 'bollards', by: 'fixture-lead', remark: 'Colour approved', html: null },
] as const

const WATCHES = [
    { docket: 'lines', by: 'fixture-crew' },
    { docket: 'crane', by: 'fixture-lead' },
    { docket: 'bollards', by: 'fixture-hand' },
] as const

function emailOf(personId: string): string {
    const person = people.find((candidate) => candidate.id === personId)
    if (!person) throw new Error(`fixture seed rows: no seed person ${personId}`)
    return person.email
}

/**
 * The seeder. `@public`: the framework's seeder looks it up by name on the seam's namespace (`@sssb/kit/db/seed`), which
 * knip cannot follow.
 *
 * @public
 */
export const appSeedRows: AppSeedRows = async ({ db }: AppSeedContext) => {
    if (await db.selectFrom('dockets').select('id').limit(1).executeTakeFirst()) return

    const tenantIds = new Map(
        (await db.selectFrom('tenants').select(['slug', 'id']).execute()).map((t) => [t.slug, t.id]),
    )
    const orgs = await db.selectFrom('organizations').select(['slug', 'id', 'tenant_id']).execute()
    const docketIds = new Map<string, { id: string; tenantId: string; orgId: string }>()
    for (const docket of DOCKETS) {
        const tenantId = tenantIds.get(docket.tenant)
        const orgId = orgs.find((org) => org.slug === docket.org && org.tenant_id === tenantId)?.id
        if (!tenantId || !orgId) continue
        const row = await db
            .insertInto('dockets')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                label: docket.label,
                body: docket.body,
                created_by_user_id: docket.by,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        docketIds.set(docket.key, { id: row.id, tenantId, orgId })
    }
    for (const stamp of STAMPS) {
        const docket = docketIds.get(stamp.docket)
        if (!docket) continue
        await db
            .insertInto('docket_stamps')
            .values({
                tenant_id: docket.tenantId,
                org_id: docket.orgId,
                stamped_by: stamp.by,
                stamper_email: emailOf(stamp.by),
                remark: stamp.remark,
                remark_html: stamp.html,
            })
            .execute()
    }
    for (const watch of WATCHES) {
        const docket = docketIds.get(watch.docket)
        if (!docket) continue
        await db
            .insertInto('docket_watches')
            .values({
                tenant_id: docket.tenantId,
                org_id: docket.orgId,
                watcher_id: watch.by,
                watcher_email: emailOf(watch.by),
            })
            .execute()
    }
}
