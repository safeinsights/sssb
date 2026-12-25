import { Kysely, sql } from 'kysely'
import { Migrator } from 'kysely/migration'
import { expect, test } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { schemaOf } from '../testing/conformance/db'
import { frameworkMigrations } from './migrations/index'
import type { DB } from './schema'

/**
 * Every framework migration's `down` (safeinsights/sssb#1053). SSSB never runs one, so nothing but this says they work:
 * each is taken back in turn, newest first, and must leave the schema the migration before it had left, down to the
 * functions' bodies and the policies. Then the whole sequence applies again over what the last one left.
 */

/** `schemaOf`, with what a `down` most often gets wrong and it leaves out: a function's body and who may run it. */
async function snapshot(db: Kysely<DB>) {
    const { rows: bodies } = await sql`
        SELECT p.proname, pg_get_functiondef(p.oid) AS definition,
            has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user_may_execute
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prokind = 'f'
        ORDER BY 1, pg_get_function_identity_arguments(p.oid)`.execute(db)
    return { ...(await schemaOf(db)), bodies }
}

/** The migrations whose `down` does nothing, on purpose: each leaves what it made, and why that is safe. */
const LEFT_IN_PLACE: Record<string, string> = {
    '0024_erase_held_notices':
        'putting back the eraser 0023 made would bring back the join 0024 closes, and 0023 drops the function',
}

test('each framework migration taken back leaves the schema before it', { timeout: 120_000 }, async () => {
    const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    const migrator = new Migrator({ db, provider: { getMigrations: async () => frameworkMigrations } })
    const names = Object.keys(frameworkMigrations).sort()
    // Not 0001's: the migrator makes its own tables as it runs, so what 0001 leaves is checked on its own below.
    const before = new Map<string, Awaited<ReturnType<typeof snapshot>>>()
    const after = new Map<string, Awaited<ReturnType<typeof snapshot>>>()
    for (const name of names) {
        if (name !== names[0]) before.set(name, await snapshot(db))
        const { error, results } = await migrator.migrateUp()
        expect(error, `${name} up`).toBeUndefined()
        expect(results?.map((result) => result.migrationName)).toEqual([name])
        if (name in LEFT_IN_PLACE) after.set(name, await snapshot(db))
    }
    const latest = await snapshot(db)

    for (const name of [...names].reverse()) {
        const { error, results } = await migrator.migrateDown()
        expect(error, `${name} down`).toBeUndefined()
        expect(results?.map((result) => result.migrationName)).toEqual([name])
        const expected = name in LEFT_IN_PLACE ? after.get(name) : before.get(name)
        if (expected) expect(await snapshot(db), `the schema after ${name} down`).toEqual(expected)
    }

    const empty = await snapshot(db)
    expect(empty.rls.map((table) => (table as { relname: string }).relname).sort()).toEqual([
        'kysely_migration',
        'kysely_migration_lock',
    ])
    expect([empty.bodies, empty.policies, empty.triggers]).toEqual([[], [], []])

    const { error } = await migrator.migrateToLatest()
    expect(error, 'every migration up again').toBeUndefined()
    expect(await snapshot(db)).toEqual(latest)
    await db.destroy()
})
