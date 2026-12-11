import { Kysely, sql } from 'kysely'
import type { Migration } from 'kysely/migration'
import { describe, expect, test } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { buildPreUpdate, schemaOf } from '../testing/conformance/db'
import { appRoles } from './app-roles'
import { migrateRegistryToLatest, migrateToLatest, outOfSequence } from './migrate'
import { frameworkMigrations } from './migrations/index'
import type { DB } from './schema'

/**
 * The upgrade guard's own behaviour. Framework migrations (0001–0999) and the app's (≥1001) are two sequences
 * interleaved by name, so a NEW framework migration arriving in an SSSB update sorts BEFORE app migrations the
 * database already ran. What depends on how an APP's migrations compose with the framework's (the numbering, and the
 * upgrade path to the same schema as a fresh database) is the conformance suite's `migration-order` check
 * (packages/kit/src/testing/conformance/db.ts), which every app runs against its own seam and the kit runs against
 * its fixture. The cases here exercise the guard on the framework's sequence or a synthetic registry, which no app's
 * migrations can change, so they run once, here.
 */

/** A migration from raw SQL, for the synthetic registry below. */
const step = (statement: string): Migration => ({ up: async (db) => void (await sql.raw(statement).execute(db)) })

describe('outOfSequence', () => {
    test('lets a framework migration run after app migrations, and nothing else out of order', () => {
        const executed = ['0001_a', '0013_b', '1001_c', '1006_f']
        expect(outOfSequence(executed, ['0014_new'])).toEqual([])
        expect(outOfSequence(executed, ['1007_g'])).toEqual([])
        // An app migration that sorts before an app migration already applied (two branches' 1005/1006).
        expect(outOfSequence(executed, ['1005_e', '1007_g'])).toEqual(['1005_e'])
        // A framework migration that sorts before one already applied: a renumbered or late framework one.
        expect(outOfSequence(executed, ['0012_late'])).toEqual(['0012_late'])
    })
})

describe('migrateToLatest', () => {
    test(
        'refuses, before running anything, a migration that would run after a later one of its own sequence',
        { timeout: 30_000 },
        async () => {
            // The framework sequence always has several migrations, so the case does not depend on what a seam
            // registers. outOfSequence's unit case covers the app sequence.
            const first = Object.keys(frameworkMigrations).sort()[0]!
            const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
            await migrateToLatest(db)
            // The database forgets it ran the FIRST framework migration, as if it had been renumbered below
            // migrations already applied.
            await sql`DELETE FROM kysely_migration WHERE name = ${first}`.execute(db)
            await expect(migrateToLatest(db)).rejects.toThrow(
                new RegExp(`out of order within their sequence: ${first}`),
            )
            await db.destroy()
        },
    )

    test(
        "a renamed migration still gets Kysely's missing-migration error, not the out-of-order one",
        { timeout: 30_000 },
        async () => {
            const renamed = Object.keys(frameworkMigrations).sort()[1]!
            const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
            await migrateToLatest(db)
            // The database ran a migration under a name the code no longer has; the code's name is pending.
            await sql`UPDATE kysely_migration SET name = ${`${renamed}_old_name`} WHERE name = ${renamed}`.execute(db)
            await expect(migrateToLatest(db)).rejects.toThrow(
                new RegExp(`previously executed migration ${renamed}_old_name is missing`),
            )
            await db.destroy()
        },
    )

    test(
        'an app migration that builds on the newest framework migration arrives with it, and both apply',
        { timeout: 30_000 },
        async () => {
            // A synthetic registry, so the case does not depend on what SSSB's newest migration happens to
            // be: the app's 1002 indexes a column that only the framework's 0002 adds.
            const registry: Record<string, Migration> = {
                '0001_base': step('CREATE TABLE base (id int)'),
                '0002_newest': step('ALTER TABLE base ADD COLUMN detail text'),
                '1001_app': step('CREATE TABLE app_thing (id int)'),
                '1002_app_on_newest': step('CREATE INDEX base_detail_idx ON base (detail)'),
            }
            const upgraded = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
            expect(await buildPreUpdate(upgraded, registry, '0002_newest')).toEqual(['0001_base', '1001_app'])

            await migrateRegistryToLatest(upgraded, registry)
            const ran = await sql<{ name: string }>`SELECT name FROM kysely_migration`.execute(upgraded)
            expect(ran.rows.map((row) => row.name).sort()).toEqual(Object.keys(registry).sort())

            const fresh = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
            await migrateRegistryToLatest(fresh, registry)
            expect(await schemaOf(upgraded)).toEqual(await schemaOf(fresh))
            await upgraded.destroy()
            await fresh.destroy()
        },
    )
})

/**
 * safeinsights/sssb#345: migration 0001 adopts an `app_user` that already exists, and every `withTenant` runs as it, so
 * one that bypasses row-level security is refused on every migrate, before the migrations and after them.
 */
describe('migrateToLatest refuses an app_user that is not ordinary', () => {
    async function migratedThen(setup: (db: Kysely<DB>) => Promise<void>): Promise<Kysely<DB>> {
        const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
        await setup(db)
        return db
    }

    test('an adopted app_user with BYPASSRLS, before any migration runs', { timeout: 30_000 }, async () => {
        const db = await migratedThen(async (db) => {
            await sql`CREATE ROLE app_user NOLOGIN BYPASSRLS`.execute(db)
        })
        await expect(migrateToLatest(db)).rejects.toThrow(/is not an ordinary role \("app_user" BYPASSRLS\)/)
        const { rows } = await sql<{
            found: string | null
        }>`SELECT to_regclass('public.tenants')::text AS found`.execute(db)
        expect(rows[0]!.found).toBeNull()
        await db.destroy()
    })

    test('an app_user made SUPERUSER after migrating, with nothing pending', { timeout: 30_000 }, async () => {
        const db = await migratedThen(async (db) => {
            await migrateToLatest(db)
            await sql`ALTER ROLE app_user SUPERUSER`.execute(db)
        })
        await expect(migrateToLatest(db)).rejects.toThrow(/is not an ordinary role \("app_user" SUPERUSER[;)]/)
        await db.destroy()
    })

    test(
        "an app_user that is a member of a predefined role, or of the tables' owner",
        { timeout: 60_000 },
        async () => {
            const maintains = await migratedThen(async (db) => {
                await migrateToLatest(db)
                await sql`GRANT pg_read_all_data TO app_user`.execute(db)
            })
            await expect(migrateToLatest(maintains)).rejects.toThrow(/member of "pg_read_all_data"/)
            await maintains.destroy()

            const owns = await migratedThen(async (db) => {
                await migrateToLatest(db)
                // NOLOGIN and attribute-free: ordinary in shape, so only the ownership makes it the owner's power.
                await sql`CREATE ROLE probe_owner NOLOGIN`.execute(db)
                await sql`ALTER TABLE jobs OWNER TO probe_owner`.execute(db)
                await sql`GRANT probe_owner TO app_user`.execute(db)
            })
            await expect(migrateToLatest(owns)).rejects.toThrow(
                /"app_user" member of "probe_owner", which owns relation public\.jobs/,
            )
            await owns.destroy()
        },
    )

    test('a migration that makes app_user more than ordinary fails the migrate', { timeout: 30_000 }, async () => {
        const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
        await expect(
            migrateRegistryToLatest(db, {
                ...frameworkMigrations,
                '1001_widen': step('ALTER ROLE app_user BYPASSRLS'),
            }),
        ).rejects.toThrow(/is not an ordinary role \("app_user" BYPASSRLS\)/)
        await db.destroy()
    })

    test(
        "an app_user that owns a relation itself, or is a member of a schema's owner",
        { timeout: 60_000 },
        async () => {
            const owner = await migratedThen(async (db) => {
                await migrateToLatest(db)
                await sql`ALTER TABLE jobs OWNER TO app_user`.execute(db)
            })
            await expect(migrateToLatest(owner)).rejects.toThrow(/"app_user" owner of relation public\.jobs/)
            await owner.destroy()

            const schema = await migratedThen(async (db) => {
                await migrateToLatest(db)
                await sql`CREATE ROLE probe_schema_owner NOLOGIN`.execute(db)
                await sql`CREATE SCHEMA probe_side AUTHORIZATION probe_schema_owner`.execute(db)
                await sql`GRANT probe_schema_owner TO app_user`.execute(db)
            })
            await expect(migrateToLatest(schema)).rejects.toThrow(
                /"app_user" member of "probe_schema_owner", which owns schema probe_side/,
            )
            await schema.destroy()
        },
    )

    test(
        'an app_user that owns a function or a type, or is a member of the role migrating',
        { timeout: 60_000 },
        async () => {
            const owns = await migratedThen(async (db) => {
                await migrateToLatest(db)
                await sql`CREATE ROLE probe_function_owner NOLOGIN`.execute(db)
                await sql`CREATE FUNCTION probe_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`.execute(db)
                await sql`ALTER FUNCTION probe_fn() OWNER TO probe_function_owner`.execute(db)
                await sql`GRANT probe_function_owner TO app_user`.execute(db)
            })
            await expect(migrateToLatest(owns)).rejects.toThrow(
                /"app_user" member of "probe_function_owner", which owns function probe_fn\(\)/,
            )
            await owns.destroy()

            const type = await migratedThen(async (db) => {
                await migrateToLatest(db)
                await sql`CREATE TYPE probe_mood AS ENUM ('calm')`.execute(db)
                await sql`ALTER TYPE probe_mood OWNER TO app_user`.execute(db)
            })
            await expect(migrateToLatest(type)).rejects.toThrow(/"app_user" owner of type probe_mood/)
            await type.destroy()

            // A member of the role migrating. pglite migrates as a superuser that owns every table, so the owner scan (and
            // refusedOf, for a superuser) refuse this too: the migrating-role arm is not pinned on its own here. It is for a
            // database where that role owns nothing yet.
            const migrator = await migratedThen(async (db) => {
                await migrateToLatest(db)
                await sql`GRANT postgres TO app_user`.execute(db)
            })
            await expect(migrateToLatest(migrator)).rejects.toThrow(/"app_user" member of "postgres"/)
            await migrator.destroy()
        },
    )

    test('a role the app names that is not ordinary, which app_user may SET ROLE to', { timeout: 30_000 }, async () => {
        const named = (await appRoles())[0]
        expect(named).toBeDefined()
        const db = await migratedThen(async (db) => {
            await migrateToLatest(db)
            await sql.raw(`ALTER ROLE ${named} BYPASSRLS`).execute(db)
        })
        await expect(migrateToLatest(db)).rejects.toThrow(new RegExp(`"${named}" BYPASSRLS`))
        await db.destroy()
    })

    test('an ordinary app_user, adopted or created, migrates', { timeout: 30_000 }, async () => {
        const db = await migratedThen(async (db) => {
            await sql`CREATE ROLE app_user NOLOGIN`.execute(db)
            await sql`CREATE ROLE probe_other_app NOLOGIN`.execute(db)
            await sql`GRANT probe_other_app TO app_user`.execute(db)
        })
        await migrateToLatest(db)
        await migrateToLatest(db)
        await db.destroy()
    })
})
