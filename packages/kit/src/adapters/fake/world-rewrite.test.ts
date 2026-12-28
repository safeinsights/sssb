import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { verifyServiceCaller } from '../../service-auth/verify'

/**
 * A Simulator reset, save or restore racing ordinary requests (safeinsights/sssb#1224, #1225): the new world is ready
 * when the call answers, and a query asked for while it runs, by a handle taken before it or after, runs on the new
 * world, never on one whose tables do not exist yet.
 */

/** Counts the seeder's runs, started and finished: a world is ready once its seed has finished. */
const seeds = vi.hoisted(() => ({ started: 0, finished: 0 }))
vi.mock('../../db/seed', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../db/seed')>()
    return {
        ...actual,
        seedDb: async (...args: Parameters<typeof actual.seedDb>) => {
            seeds.started += 1
            await actual.seedDb(...args)
            seeds.finished += 1
        },
    }
})

/** Holds a keypair's generation, when a test arms it, so a reset can run inside a mint. */
const keypair = vi.hoisted(() => ({ hold: undefined as undefined | { started: () => void; until: Promise<void> } }))
vi.mock('jose', async (importOriginal) => {
    const actual = await importOriginal<typeof import('jose')>()
    return {
        ...actual,
        generateKeyPair: async (...args: Parameters<typeof actual.generateKeyPair>) => {
            const hold = keypair.hold
            keypair.hold = undefined
            if (hold) {
                hold.started()
                await hold.until
            }
            return actual.generateKeyPair(...args)
        },
    }
})

const tmp = makeTestTmpDir('app-world-rewrite-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(async () => {
    const { closeFakeDb } = await import('./db')
    await closeFakeDb()
    delete process.env['APP_DATA_DIR']
})

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; settle: () => void } {
    let settle!: () => void
    const promise = new Promise<void>((resolve) => (settle = resolve))
    return { promise, settle }
}

/** Lets every microtask queued so far run, and the turn of the queue they start. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** A tenant only the world it was written to holds: the seed writes none of this name. */
async function markWorld(): Promise<void> {
    const { fakeDb } = await import('./db')
    await fakeDb.getDb().insertInto('tenants').values({ slug: 'old-world-marker', name: 'Old world' }).execute()
}

async function slugs(): Promise<string[]> {
    const { fakeDb } = await import('./db')
    const rows = await fakeDb.getDb().selectFrom('tenants').select('slug').execute()
    return rows.map((row) => row.slug)
}

describe('a world rewrite and the requests around it', () => {
    test('reset, save and restore each answer with the new world migrated and seeded', async () => {
        const { fakeDb } = await import('./db')
        const { resetWorld, restoreSnapshot, saveSnapshot } = await import('./simulator-admin')
        await fakeDb.ready()

        for (const rewrite of [
            () => resetWorld(),
            () => saveSnapshot('rewrite-a'),
            () => restoreSnapshot('rewrite-a'),
        ]) {
            const before = seeds.started
            await rewrite()
            // The seed ran for the new world inside the call, and finished before it answered: the next request opens
            // nothing.
            expect(seeds.started).toBe(before + 1)
            expect(seeds.finished).toBe(seeds.started)
        }
    })

    test('a query asked for while a reset waits to start runs on the new world, after the running transaction', async () => {
        const { fakeDb } = await import('./db')
        const { resetWorld } = await import('./simulator-admin')
        await fakeDb.ready()
        // A handle taken before the reset, as a route takes it after `ready()`.
        const db = fakeDb.getDb()
        await markWorld()

        // A request mid-transaction on the old world holds the one connection.
        const inside = deferred()
        const finish = deferred()
        const running = db.transaction().execute(async (trx) => {
            await trx.selectFrom('tenants').select('id').execute()
            inside.settle()
            await finish.promise
            return (await trx.selectFrom('tenants').select('slug').execute()).map((row) => row.slug)
        })
        await inside.promise

        let resetDone = false
        const resetting = resetWorld().then(() => (resetDone = true))
        await flush()
        // The reset waits for the running transaction: nothing closes the world underneath it.
        expect(resetDone).toBe(false)

        // The query the issue saw fail with 42P01, asked for while the reset waits.
        const straddling = db
            .selectFrom('service_keys')
            .select('id')
            .where('revoked_at', 'is', null)
            .execute()
            .then(async (rows) => ({ rows, tenants: await slugs() }))

        finish.settle()
        // The transaction finished on the world it began on.
        expect(await running).toContain('old-world-marker')
        await resetting
        const { rows, tenants } = await straddling
        expect(rows).toEqual([])
        // The new world, seeded: the old one's marker is gone, the seed's tenants are there.
        expect(tenants).not.toContain('old-world-marker')
        expect(tenants).toEqual(expect.arrayContaining(['harbor', 'lakeside']))
    })

    test('ready() and withTenant asked for during a reset wait for the new world', async () => {
        const { fakeDb } = await import('./db')
        const { resetWorld } = await import('./simulator-admin')
        await fakeDb.ready()
        await markWorld()
        const harbor = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()

        const before = seeds.finished
        const resetting = resetWorld()
        await flush()
        await fakeDb.ready()
        // It answered once the new world's seed had finished.
        expect(seeds.finished).toBe(before + 1)
        expect(await slugs()).not.toContain('old-world-marker')
        await resetting

        // The new world's harbor has a new id: the old one names no tenant there.
        const fresh = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        expect(fresh.id).not.toBe(harbor.id)
        const scoped = await fakeDb.withTenant(fresh.id, (trx) =>
            trx.selectFrom('organizations').select('slug').execute(),
        )
        expect(scoped.length).toBeGreaterThan(0)
    })

    test('ready() inside withTenant answers while a reset waits for that transaction', async () => {
        const { fakeDb } = await import('./db')
        const { resetWorld } = await import('./simulator-admin')
        await fakeDb.ready()
        const harbor = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const inside = deferred()
        const finish = deferred()
        const running = fakeDb.withTenant(harbor.id, async (trx) => {
            inside.settle()
            await finish.promise
            // The reset waits for this transaction: were ready() to wait for the reset, neither would ever end.
            await fakeDb.ready()
            return (await trx.selectFrom('organizations').select('id').execute()).length
        })
        await inside.promise
        const resetting = resetWorld()
        await flush()
        finish.settle()
        expect(await running).toBeGreaterThan(0)
        await resetting
    })

    test('a reset asked for inside withTenant is refused, and the world goes on', async () => {
        const { fakeDb } = await import('./db')
        const { resetWorld } = await import('./simulator-admin')
        await fakeDb.ready()
        const harbor = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        await expect(fakeDb.withTenant(harbor.id, () => resetWorld())).rejects.toThrow(
            /inside a withTenant transaction/,
        )
        expect(await slugs()).toEqual(expect.arrayContaining(['harbor', 'lakeside']))
        await fakeDb.ready()
    })

    test('a rewrite refused inside withTenant leaves ready() waiting for the one that was queued before it', async () => {
        const { fakeDb, rewriteFakeWorld } = await import('./db')
        await fakeDb.ready()
        const harbor = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const [inside, ask, finish] = [deferred(), deferred(), deferred()]
        let refusal: unknown
        const running = fakeDb.withTenant(harbor.id, async () => {
            inside.settle()
            await ask.promise
            refusal = await rewriteFakeWorld(() => {}).catch((error: unknown) => error)
            await finish.promise
        })
        await inside.promise
        const rewriting = rewriteFakeWorld(() => {})
        ask.settle()
        await vi.waitFor(() => expect(String(refusal)).toMatch(/inside a withTenant transaction/))
        let ready = false
        const readying = fakeDb.ready().then(() => (ready = true))
        await flush()
        expect(ready).toBe(false)
        finish.settle()
        await Promise.all([running, rewriting, readying])
    })

    test('a handle taken before closeFakeDb() refuses its queries, and getDb() hands out a new one', async () => {
        const { closeFakeDb, fakeDb } = await import('./db')
        await fakeDb.ready()
        const before = fakeDb.getDb()
        await closeFakeDb()
        await expect(before.selectFrom('tenants').select('id').execute()).rejects.toThrow(/taken before closeFakeDb/)
        expect(await slugs()).toEqual(expect.arrayContaining(['harbor', 'lakeside']))
    })

    test('a service token minted across a reset names the new world, and verifies there', async () => {
        const { fakeDb } = await import('./db')
        const { resetWorld } = await import('./simulator-admin')
        const { mintServiceToken } = await import('./service-auth')
        await fakeDb.ready()
        // The keypair's generation is the window: the org was looked up on the old world before it.
        const started = deferred()
        const generate = deferred()
        keypair.hold = { started: started.settle, until: generate.promise }
        const minting = mintServiceToken('depot', 'harbor')
        await started.promise

        await resetWorld()
        generate.settle()
        const minted = await minting

        const depot = await fakeDb
            .getDb()
            .selectFrom('organizations')
            .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
            .select(['organizations.id as orgId', 'tenants.id as tenantId'])
            .where('organizations.slug', '=', 'depot')
            .where('tenants.slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        expect({ orgId: minted.orgId, tenantId: minted.tenantId }).toEqual(depot)
        const identity = await verifyServiceCaller(
            fakeDb,
            new Request('http://localhost/api/service/jobs', { headers: { authorization: `Bearer ${minted.token}` } }),
        )
        expect(identity).toMatchObject({ kind: 'org-service', orgId: depot.orgId, orgSlug: 'depot' })
    })
})
