import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'

/** What the app's seeder found through the port, in place of the `db` it is handed. */
const seeder = vi.hoisted(() => ({ tenants: [] as string[] }))
vi.mock('@sssb/app-config/seed', async (original) => ({
    ...(await original<object>()),
    appSeedRows: async () => {
        const { fakeDb } = await import('./db')
        const rows = await fakeDb.getDb().selectFrom('tenants').select('slug').execute()
        seeder.tenants = rows.map((row) => row.slug)
    },
}))

beforeAll(() => {
    process.env['APP_DATA_DIR'] = makeTestTmpDir('app-seed-handle-')
})
afterAll(async () => {
    await (await import('./db')).closeFakeDb()
    delete process.env['APP_DATA_DIR']
})

it("answers an app's seeder that asks getDb(), rather than wait for the world it is seeding", async () => {
    const { fakeDb, rewriteFakeWorld } = await import('./db')
    await fakeDb.ready()
    expect(seeder.tenants).toContain('harbor')
    seeder.tenants = []
    // And in a rewrite, asked for by a query as well as by the reset.
    await Promise.all([rewriteFakeWorld(() => {}), fakeDb.getDb().selectFrom('tenants').select('id').execute()])
    expect(seeder.tenants).toContain('harbor')
})
