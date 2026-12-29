import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnyAppPersonalData, PersonalDataHookContext, PersonalDataLockContext } from '../core/personal-data'
import type { DbPort } from '../ports/db'
import { type ErasedAccount, erasePerson, expectPersonErased } from './index'
import { makeTestTmpDir } from './tmp-dir'

// The pair an app's own test proves an inventory entry with, over the simulated database: a person the seed does not
// know, in a table it leaves empty, erased and then looked for. Nothing is mocked but, where a case says so, the app's hooks.
const hooks = vi.hoisted(() => ({ value: {} as Partial<AnyAppPersonalData> }))
vi.mock('@sssb/app-config/personal-data', async (importOriginal) => {
    const actual = await importOriginal<{ personalData: AnyAppPersonalData }>()
    return {
        get personalData() {
            return { ...actual.personalData, ...hooks.value }
        },
    }
})

const tmp = makeTestTmpDir('app-erase-person-')
const person: ErasedAccount = { id: 'fixture-visitor', emails: ['Vera.Visitor@example.test', 'vera@example.test'] }
let db: DbPort
let tenantId: string
let orgId: string

beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    db = (await import('../adapters/fake/db')).fakeDb
    await db.ready()
    const org = await db
        .getDb()
        .selectFrom('organizations')
        .select(['id', 'tenant_id'])
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    tenantId = org.tenant_id
    orgId = org.id
}, 60_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
beforeEach(async () => {
    hooks.value = {}
    await db.getDb().deleteFrom('dockets').execute()
})

/** A docket the person opened, and one someone else did. */
async function openDockets(): Promise<void> {
    await db
        .getDb()
        .insertInto('dockets')
        .values(
            [person.id, 'fixture-hand'].map((created_by_user_id) => ({
                tenant_id: tenantId,
                org_id: orgId,
                label: 'Rope',
                body: '',
                created_by_user_id,
            })),
        )
        .execute()
}
const openers = async () =>
    (await db.getDb().selectFrom('dockets').select('created_by_user_id').execute()).map((row) => row.created_by_user_id)

describe('erasePerson, then expectPersonErased', () => {
    it('erases a person the seed does not know from a table that names them, and nobody else', async () => {
        await openDockets()
        // The control: the assertion finds them before the erasure.
        await expect(expectPersonErased(db, tenantId, person)).rejects.toThrow(
            'public.dockets.created_by_user_id holds their id (1 row)',
        )

        await erasePerson(db, tenantId, person)

        await expectPersonErased(db, tenantId, person)
        const after = await openers()
        expect(after).toHaveLength(2)
        expect(after).toContain('fixture-hand')
        expect(after).toContainEqual(expect.stringMatching(/^erased:/))
    })

    it('takes the same person again: each call is an erasure of its own', async () => {
        await openDockets()
        await erasePerson(db, tenantId, person)
        await openDockets()
        await erasePerson(db, tenantId, person)
        await expectPersonErased(db, tenantId, person)
    })

    it("hands the app's hooks the person, the app's services and the store the test gives", async () => {
        const { fakeStorage } = await import('../adapters/fake/storage')
        await fakeStorage.put('visits/fixture-visitor.txt', 'hello', 'text/plain')
        const seen: { emails: readonly string[]; app: unknown }[] = []
        hooks.value = {
            erase: async ({ subject, app, storage }: PersonalDataHookContext) => {
                seen.push({ emails: subject.emails, app })
                await storage!.delete(await storage!.list('visits/'))
                return 'done'
            },
        }
        const app = { docketClerk: { stamp: (id: string) => `the test's ${id}` } }
        await erasePerson(db, tenantId, person, { app, storage: fakeStorage })
        expect(await fakeStorage.list('visits/')).toEqual([])
        // The first pass and the settle pass, each with every address.
        expect(seen).toHaveLength(2)
        for (const call of seen) {
            expect(call.app).toBe(app)
            expect([...call.emails].sort()).toEqual(['vera.visitor@example.test', 'vera@example.test'])
        }
    })

    it("throws with what the app's hook threw when the erasure never finishes", async () => {
        hooks.value = { erase: () => Promise.reject(new Error('the CRM is away')) }
        await expect(erasePerson(db, tenantId, { id: 'fixture-stuck', emails: [] })).rejects.toThrow(
            /^erasePerson: the erasure of fixture-stuck ended \w+ \(runs: .*\); the erase hook threw: the CRM is away$/,
        )
    })

    it("runs the app's lock hook with the test's services, and says what it threw", async () => {
        await openDockets()
        const app = { docketClerk: { stamp: (id: string) => `the test's ${id}` } }
        const lock = vi.fn<(context: PersonalDataLockContext) => Promise<unknown>>(async () => undefined)
        hooks.value = { lock }
        await erasePerson(db, tenantId, person, { app })
        expect(lock.mock.calls.map(([context]) => [context.pass, context.app])).toEqual([
            ['first', app],
            ['settle', app],
        ])

        // A hook written over a column the table has not is found here, on the simulated database.
        hooks.value = { lock: ({ trx }) => sql`SELECT no_such FROM dockets FOR UPDATE`.execute(trx) }
        await expect(erasePerson(db, tenantId, person)).rejects.toThrow(
            /failed \(step-4\.lock\) ×12\); the lock hook threw: column "no_such" does not exist$/,
        )
    })

    it('throws with what the database refused when an entry cannot be carried out', async () => {
        await openDockets()
        // The fixture's own lock hook needs the grant too, and would be refused first.
        hooks.value = { lock: async () => undefined }
        await sql`REVOKE UPDATE ON dockets FROM app_user`.execute(db.getDb())
        try {
            await expect(erasePerson(db, tenantId, person)).rejects.toThrow(
                /\(runs: failed \(.*\) ×12\); the database last said: permission denied for table dockets$/,
            )
        } finally {
            await sql`GRANT UPDATE ON dockets TO app_user`.execute(db.getDb())
        }
    })

    it("throws with the precheck's reason when the app says not yet", async () => {
        hooks.value = { precheck: async () => ({ ok: false, reason: 'owns-dockets' }) }
        await expect(erasePerson(db, tenantId, { id: 'fixture-owner', emails: [] })).rejects.toThrow(
            /ended blocked \(runs: blocked \(owns-dockets\) ×12\)$/,
        )
    })

    it('refuses a tenant that is not in the database', async () => {
        await expect(erasePerson(db, '00000000-0000-4000-8000-000000000000', person)).rejects.toThrow(
            'no tenant 00000000-0000-4000-8000-000000000000 with a team in the database',
        )
    })
})
