import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { orgIdForSlug } from './org-lookup'
import { InvalidTimeZoneError, orgTimeZone, orgTimeZoneForSlugs, setOrgTimeZone } from './org-time-zone'
import { tenantIdForSlug } from './tenant-lookup'

// Fixture seed (SSSB's own seam): `depot` is an org of tenant `harbor`; `wharf` belongs to `lakeside`.
const tmp = makeTestTmpDir('app-org-time-zone-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

async function world() {
    const { fakeDb } = await import('../adapters/fake/db')
    const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
    const lakeside = (await tenantIdForSlug(fakeDb, 'lakeside'))!
    const depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
    const wharf = (await orgIdForSlug(fakeDb, lakeside, 'wharf'))!
    return { db: fakeDb, harbor, depot, wharf }
}

describe("an org's display time zone", () => {
    test('starts unset, is set in its own spelling and audited, read by slugs and by id, and cleared with null', async () => {
        const { db, harbor, depot } = await world()
        expect(await orgTimeZoneForSlugs(db, 'harbor', 'depot')).toBe(null)
        const by = { tenantId: harbor, orgId: depot, actorUserId: 'fixture-lead' }
        expect(await setOrgTimeZone(db, { ...by, timeZone: 'america/chicago' })).toEqual({
            timeZone: 'America/Chicago',
        })
        expect(await orgTimeZoneForSlugs(db, 'harbor', 'depot')).toBe('America/Chicago')
        expect(await orgTimeZone(db, harbor, depot)).toBe('America/Chicago')
        // Another tenant's org of the same slug is not this one.
        expect(await orgTimeZoneForSlugs(db, 'lakeside', 'depot')).toBe(null)
        expect(await setOrgTimeZone(db, { ...by, timeZone: null })).toEqual({ timeZone: null })
        expect(await orgTimeZoneForSlugs(db, 'harbor', 'depot')).toBe(null)
        const audit = await db
            .getDb()
            .selectFrom('audit_events')
            .select(['action', 'subject_id', 'actor_user_id', 'detail'])
            .where('action', '=', 'org.time-zone-set')
            .orderBy('at')
            .execute()
        expect(audit.map((row) => row.detail)).toEqual([{ timeZone: 'America/Chicago' }, { timeZone: null }])
        expect(audit.every((row) => row.subject_id === depot && row.actor_user_id === 'fixture-lead')).toBe(true)
    })

    test("never reaches another tenant's org, and writes nothing for it", async () => {
        const { db, harbor, wharf } = await world()
        expect(
            await setOrgTimeZone(db, { tenantId: harbor, orgId: wharf, timeZone: 'Asia/Tokyo', actorUserId: 'x' }),
        ).toBe(undefined)
        expect(await orgTimeZoneForSlugs(db, 'lakeside', 'wharf')).toBe(null)
    })

    test('refuses a value that is no zone, before it writes', async () => {
        const { db, harbor, depot } = await world()
        for (const timeZone of ['Mars/Olympus', '+05:00', 'browser', '']) {
            await expect(
                setOrgTimeZone(db, { tenantId: harbor, orgId: depot, timeZone, actorUserId: 'x' }),
            ).rejects.toBeInstanceOf(InvalidTimeZoneError)
        }
        expect(await orgTimeZoneForSlugs(db, 'harbor', 'depot')).toBe(null)
    })
})
