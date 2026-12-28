import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import type { PersonalDataSubject } from '@sssb/kit/core/personal-data'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import type { StoragePort } from '@sssb/kit/ports/storage'
import { erasePerson, expectPersonErased } from '@sssb/kit/testing'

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
    // Created a quarter of an hour and a minute ago unless said otherwise: older than an upload target lives.
    const attach = async (
        uploadedBy: string,
        status: 'pending' | 'ready',
        createdAt = new Date(Date.now() - 960_000),
    ) => {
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
                    created_at: createdAt.toISOString(),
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

        expect(await personalData.erase!({ subject, db, storage, now: new Date(), pass: 'first' })).toBe('done')

        expect(deleted).toEqual([pending.key])
        expect(await row(pending.id)).toBeUndefined()
        expect(await row(ready.id)).toEqual({ status: 'ready', uploaded_by_user_id: subject.pseudonym })
        expect(await row(colleagues.id)).toEqual({ status: 'pending', uploaded_by_user_id: 'user-staying' })

        // Idempotent: the settle pass finds nothing left, and deletes no file.
        expect(await personalData.erase!({ subject, db, storage, now: new Date(), pass: 'settle' })).toBe('done')
        expect(deleted).toEqual([pending.key])
    })

    test('keeps the rows when the file cannot be deleted, so the next run finds them again', async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach, row } = await setUp()
        const pending = await attach(subject.userId, 'pending')
        const failing = { delete: () => Promise.reject(new Error('storage down')) } as unknown as StoragePort
        await expect(
            personalData.erase!({ subject, db, storage: failing, now: new Date(), pass: 'first' }),
        ).rejects.toThrow('storage down')
        expect(await row(pending.id)).toEqual({ status: 'pending', uploaded_by_user_id: subject.userId })
    })

    test('a pending upload younger than its upload target keeps its row until a later pass: the file goes each time', async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach, row } = await setUp()
        const now = new Date()
        // Its target, minted just before the row was written, can still be used for 14 more minutes.
        const young = await attach(subject.userId, 'pending', new Date(now.getTime() - 60_000))
        const { storage, deleted } = storageSpy()

        expect(await personalData.erase!({ subject, db, storage, now, pass: 'first' })).toBe('done')
        expect(deleted).toEqual([young.key])
        expect(await row(young.id)).toEqual({ status: 'pending', uploaded_by_user_id: subject.pseudonym })

        // The settle pass, 15 minutes later: the target has lapsed, so a file uploaded meanwhile goes, then the row.
        const settle = new Date(now.getTime() + 15 * 60_000)
        expect(await personalData.erase!({ subject, db, storage, now: settle, pass: 'settle' })).toBe('done')
        expect(deleted).toEqual([young.key, young.key])
        expect(await row(young.id)).toBeUndefined()
    })

    test('on the settle pass, a pending upload still younger than its target holds the erasure open (pending) until it lapses', async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach, row } = await setUp()
        const first = new Date()
        const { storage, deleted } = storageSpy()
        expect(await personalData.erase!({ subject, db, storage, now: first, pass: 'first' })).toBe('done')
        // A target minted between the passes, its row written ten minutes after the first pass.
        const late = await attach(subject.userId, 'pending', new Date(first.getTime() + 10 * 60_000))
        const settle = new Date(first.getTime() + 15 * 60_000)
        expect(await personalData.erase!({ subject, db, storage, now: settle, pass: 'settle' })).toBe('pending')
        expect(deleted).toEqual([late.key])
        expect(await row(late.id)).toEqual({ status: 'pending', uploaded_by_user_id: subject.pseudonym })

        // Resumed once the target has lapsed: the file goes again, then the row, and the hook is done.
        const resumed = new Date(first.getTime() + 26 * 60_000)
        expect(await personalData.erase!({ subject, db, storage, now: resumed, pass: 'settle' })).toBe('done')
        expect(deleted).toEqual([late.key, late.key])
        expect(await row(late.id)).toBeUndefined()
    })

    test('an app without storage has no files: only the rows go', async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach, row } = await setUp()
        const pending = await attach(subject.userId, 'pending')
        expect(await personalData.erase!({ subject, db, storage: null, now: new Date(), pass: 'first' })).toBe('done')
        expect(await row(pending.id)).toBeUndefined()
    })
})

describe("the desk's export hook (attachments)", () => {
    test("hands over the person's attachments, without their storage keys, and each stored file", async () => {
        const { personalData } = await import('./personal-data')
        const { db, subject, attach } = await setUp()
        const ready = await attach(subject.userId, 'ready')
        const pending = await attach(subject.userId, 'pending')
        await attach('user-staying', 'ready')
        const bodies = new Map([[ready.key, new TextEncoder().encode('the notes')]])
        const storage = {
            get: vi.fn(async (key: string) => {
                const body = bodies.get(key)
                return body ? { body, contentType: 'text/plain' } : null
            }),
        } as unknown as StoragePort
        const exportSubject = { ...subject, pseudonym: '', unlinked: '' }

        const made = await personalData.export!({ subject: exportSubject, db, storage, now: new Date(), pass: 'first' })

        const rows = made.sections?.['attachments'] ?? []
        expect(rows.map((row) => row['id']).sort()).toEqual([ready.id, pending.id].sort())
        for (const row of rows) {
            expect(Object.keys(row).sort()).toEqual(
                ['content_type', 'created_at', 'filename', 'id', 'kind', 'org_id', 'size_bytes', 'status'].sort(),
            )
        }
        // The pending upload's file never landed: only the stored one is handed over.
        expect(made.files?.map((file) => file.path)).toEqual([`attachments/${ready.id}/notes.txt`])
        expect(new TextDecoder().decode(made.files?.[0]?.body)).toBe('the notes')

        // Storage `none`: the rows alone.
        const bare = await personalData.export!({
            subject: exportSubject,
            db,
            storage: null,
            now: new Date(),
            pass: 'first',
        })
        expect(bare.sections?.['attachments']).toHaveLength(2)
        expect(bare.files).toEqual([])
    })
})

// An inventory entry proved by hand, for what the seed holds no row of and the conformance suite's `personal-data` check
// therefore cannot see: an escalation decided by someone who has since left.
test('who decided an escalation becomes the evidence pseudonym when they are erased, and who raised it stays', async () => {
    const { db, subject } = await setUp()
    const { tenantId } = subject
    const decider = { id: subject.userId, emails: subject.emails }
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
