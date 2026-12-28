import { afterAll, beforeAll, expect, test } from 'vitest'
import type { DbPort } from '@sssb/kit/ports/db'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import { erasePerson, expectPersonErased } from '@sssb/kit/testing'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'

/**
 * An inventory entry proved by hand, for what the seed holds no row of and the conformance suite's `personal-data` check
 * therefore cannot see: an escalation someone who has since left DECIDED. Insert, erase, look.
 */
const tmp = makeTestTmpDir('app-personal-data-')
let db: DbPort
beforeAll(async () => {
    process.env.APP_DATA_DIR = tmp
    db = (await import('@sssb/kit/adapters/fake/db')).fakeDb
    await db.ready()
}, 60_000)
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

test('who decided an escalation becomes the evidence pseudonym when they are erased, and who raised it stays', async () => {
    const tenantId = (await tenantIdForSlug(db, 'northwind'))!
    const decider = { id: 'person-gone', emails: ['gone@example.test'] }
    const { id } = await db
        .getDb()
        .insertInto('escalations')
        .values({
            tenant_id: tenantId,
            requester_org_id: (await orgIdForSlug(db, tenantId, 'frontline'))!,
            responder_org_id: (await orgIdForSlug(db, tenantId, 'platform'))!,
            created_by_user_id: 'person-admin',
            decided_by_user_id: decider.id,
            subject: 'Badge printer',
            body: '',
            status: 'accepted',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    await expect(expectPersonErased(db, tenantId, decider)).rejects.toThrow('escalations.decided_by_user_id')

    await erasePerson(db, tenantId, decider)

    await expectPersonErased(db, tenantId, decider)
    const row = await db
        .getDb()
        .selectFrom('escalations')
        .select(['created_by_user_id', 'decided_by_user_id'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    expect(row).toEqual({ created_by_user_id: 'person-admin', decided_by_user_id: expect.stringMatching(/^erased:/) })
})
