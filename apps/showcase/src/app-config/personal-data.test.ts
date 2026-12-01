import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import type { PersonalDataSubject } from '@sssb/kit/core/personal-data'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import type { StoragePort } from '@sssb/kit/ports/storage'

// Point all fake-adapter state at a throwaway dir BEFORE importing anything that touches pglite.
const tmp = makeTestTmpDir('app-personal-data-')
beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

let serial = 0

/** A person to erase from northwind, and an attachment helper in their team. */
async function setUp() {
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    await fakeDb.ready()
    const tenantId = (await tenantIdForSlug(fakeDb, 'northwind'))!
    const orgId = (await orgIdForSlug(fakeDb, tenantId, 'frontline'))!
    serial += 1
    const subject: PersonalDataSubject = {
        tenantId,
        tenantSlug: 'northwind',
        requestId: '00000000-0000-4000-8000-000000000001',
        userId: `user-leaving-${serial}`,
        emails: [`leaving-${serial}@northwind.example`],
        pseudonym: 'erased:00000000-0000-4000-8000-00000000000a',
        unlinked: 'erased:00000000-0000-4000-8000-00000000000b',
    }
    const attach = async (uploadedBy: string, status: 'pending' | 'ready') => {
        const row = await fakeDb.withTenant(tenantId, (trx) =>
            trx
                .insertInto('attachments')
                .values({
                    tenant_id: tenantId,
                    org_id: orgId,
                    kind: 'upload',
                    filename: 'notes.txt',
                    content_type: 'text/plain',
                    storage_key: `attachments/${tenantId}/${uploadedBy}-${status}-${serial}/notes.txt`,
                    status,
                    uploaded_by_user_id: uploadedBy,
                })
                .returning(['id', 'storage_key'])
                .executeTakeFirstOrThrow(),
        )
        return { id: row.id, key: row.storage_key }
    }
    const row = (id: string) =>
        fakeDb.withTenant(tenantId, (trx) =>
            trx
                .selectFrom('attachments')
                .select(['status', 'uploaded_by_user_id'])
                .where('id', '=', id)
                .executeTakeFirst(),
        )
    return { db: fakeDb, subject, attach, row }
}

const storageSpy = () => {
    const deleted: string[] = []
    const storage = {
        delete: vi.fn(async (keys: readonly string[]) => {
            deleted.push(...keys)
        }),
    } as unknown as StoragePort
    return { storage, deleted }
}

describe("the desk's erase hook (attachments)", () => {
    test("deletes the person's unconfirmed uploads, file first, and pseudonymises their confirmed ones", async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach, row } = await setUp()
        const pending = await attach(subject.userId, 'pending')
        const ready = await attach(subject.userId, 'ready')
        const colleagues = await attach('user-staying', 'pending')
        const { storage, deleted } = storageSpy()

        expect(await personalData.erase!({ subject, db, storage, now: new Date() })).toBe('done')

        expect(deleted).toEqual([pending.key])
        expect(await row(pending.id)).toBeUndefined()
        expect(await row(ready.id)).toEqual({ status: 'ready', uploaded_by_user_id: subject.pseudonym })
        expect(await row(colleagues.id)).toEqual({ status: 'pending', uploaded_by_user_id: 'user-staying' })

        // Idempotent: the settle pass finds nothing left, and deletes no file.
        expect(await personalData.erase!({ subject, db, storage, now: new Date() })).toBe('done')
        expect(deleted).toEqual([pending.key])
    })

    test('keeps the rows when the file cannot be deleted, so the next run finds them again', async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach, row } = await setUp()
        const pending = await attach(subject.userId, 'pending')
        const failing = { delete: () => Promise.reject(new Error('storage down')) } as unknown as StoragePort
        await expect(personalData.erase!({ subject, db, storage: failing, now: new Date() })).rejects.toThrow(
            'storage down',
        )
        expect(await row(pending.id)).toEqual({ status: 'pending', uploaded_by_user_id: subject.userId })
    })

    test('an app without storage has no files: only the rows go', async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach, row } = await setUp()
        const pending = await attach(subject.userId, 'pending')
        expect(await personalData.erase!({ subject, db, storage: null, now: new Date() })).toBe('done')
        expect(await row(pending.id)).toBeUndefined()
    })
})
