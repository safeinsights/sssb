import { randomUUID } from 'node:crypto'
import { type Kysely, sql } from 'kysely'
import type { Migration } from 'kysely/migration'
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from 'vitest'
import { migrateRegistryToLatest } from '../../db/migrate'
import { FilteredMigrationError, refuseFilteredDowns } from '../../db/migration-row-security'
import { migrations } from '../../db/migrations/index'
import { dropPassRole, type OwnerPassSubject, runOwnerPass } from '../../db/owner-pass'
import type { DB } from '../../db/schema'
import { runDataApiOwnerPass } from './contract-data-api'
import { type ContractServer, startContractServer } from './contract-postgres'

/**
 * The owner pass's check on migrations (../../db/migration-row-security.ts, safeinsights/sssb#1334), on real Postgres:
 * first the fault, on a table that has rows, then the pass over the fixture's migrations with one more, through both
 * transports.
 */

/** What Kysely hands a migration. */
type Db = Parameters<Migration['up']>[0]

let server: ContractServer

beforeAll(async () => {
    server = await startContractServer('sssb-migration-row-security')
}, 120_000)

afterAll(async () => {
    await server?.stop()
})

const TENANT = sql.raw(`NULLIF(current_setting('app.current_tenant', true), '')::uuid`)

/** What the pass threw over the fixture's migrations and these (null when it passed). */
async function passWith(
    more: Record<string, Migration>,
    seam: OwnerPassSubject['seam'] = {},
    through: 'pg' | 'data-api' = 'pg',
): Promise<unknown> {
    const subject = { registry: { ...migrations, ...more }, seam }
    const admin = server.connectAsSuperuser(server.maintenanceDatabase)
    const run =
        through === 'data-api'
            ? runDataApiOwnerPass(server, subject)
            : runOwnerPass(
                  {
                      admin,
                      superuser: server.superuser,
                      maintenanceDatabase: server.maintenanceDatabase,
                      connect: (login) => server.connect(login),
                  },
                  expect,
                  subject,
              )
    const outcome = await run.then(
        () => null,
        (error: unknown) => error,
    )
    await admin.destroy()
    return outcome
}

/** The pass's own warnings: a pool may also say that dropping the pass's database ended an idle connection. */
const downsWarned = (warned: { mock: { calls: unknown[][] } }) =>
    warned.mock.calls.flat().filter((line) => String(line).startsWith('SSSB owner pass:'))

function expectRefused(outcome: unknown, start: string): void {
    expect(outcome).toBeInstanceOf(FilteredMigrationError)
    expect((outcome as Error).message).toContain(start)
}

const addTouched = (db: Db) =>
    sql`ALTER TABLE dockets ADD COLUMN touched_at timestamptz NOT NULL DEFAULT now()`.execute(db)
const dropTouched = (db: Db) => sql`ALTER TABLE dockets DROP COLUMN touched_at`.execute(db)
const lift = (db: Db, table: string) => sql`ALTER TABLE ${sql.id(table)} NO FORCE ROW LEVEL SECURITY`.execute(db)
const force = (db: Db, table: string) => sql`ALTER TABLE ${sql.id(table)} FORCE ROW LEVEL SECURITY`.execute(db)

const backfill: Migration = {
    async up(db) {
        await addTouched(db)
        await sql`UPDATE dockets SET touched_at = created_at`.execute(db)
    },
    async down(db) {
        await dropTouched(db)
    },
}

/** A foreign key to and from tables that both have FORCE. */
const addKey = (db: Db) =>
    sql`ALTER TABLE docket_stamps ADD CONSTRAINT stamps_docket FOREIGN KEY (id) REFERENCES dockets (id)`.execute(db)

const loopOverTenants = sql`DO $$
    DECLARE each_tenant uuid;
    BEGIN
        FOR each_tenant IN SELECT id FROM tenants LOOP
            PERFORM set_config('app.current_tenant', each_tenant::text, true);
            UPDATE dockets SET touched_at = created_at;
        END LOOP;
    END $$`

describe('what a deployment does today, which no error says', () => {
    test("an ordinary owner's backfill changes no row, and a foreign key it adds is valid over orphans", async () => {
        const stamp = Date.now()
        const login = { user: `sssb_backfill_${stamp}`, password: randomUUID() }
        const database = `sssb_backfill_db_${stamp}`
        const admin = server.connectAsSuperuser(server.maintenanceDatabase)
        onTestFinished(async () => {
            await sql`DROP DATABASE IF EXISTS ${sql.id(database)} WITH (FORCE)`.execute(admin)
            await dropPassRole(admin, login.user)
            await admin.destroy()
        })
        await sql`CREATE ROLE ${sql.id(login.user)} LOGIN NOSUPERUSER PASSWORD ${sql.lit(login.password)}`.execute(
            admin,
        )
        await sql`CREATE DATABASE ${sql.id(database)} OWNER ${sql.id(login.user)}`.execute(admin)
        const owner = server.connect({ ...login, database })
        const superuser = server.connectAsSuperuser(database)
        for (const table of ['parents', 'children']) {
            await sql`CREATE TABLE ${sql.id(table)} (id int PRIMARY KEY, parent int, copied int, tenant_id uuid)`.execute(
                owner,
            )
            await sql`ALTER TABLE ${sql.id(table)} ENABLE ROW LEVEL SECURITY`.execute(owner)
            await force(owner, table)
            await sql`CREATE POLICY own ON ${sql.id(table)} USING (tenant_id = ${TENANT})`.execute(owner)
        }
        await sql`INSERT INTO children VALUES (1, 404, NULL, gen_random_uuid())`.execute(superuser)

        const update = () => sql`UPDATE children SET copied = id`.execute(owner)
        const key = () =>
            sql`ALTER TABLE children ADD CONSTRAINT to_parent FOREIGN KEY (parent) REFERENCES parents (id)`.execute(
                owner,
            )
        expect((await update()).numAffectedRows).toBe(0n)
        await key()
        const { rows } = await sql`SELECT convalidated FROM pg_constraint WHERE conname = 'to_parent'`.execute(owner)
        expect(rows).toEqual([{ convalidated: true }])

        // ...and with FORCE lifted, as the guide says: the row is reached, and the orphan is found.
        await sql`ALTER TABLE children DROP CONSTRAINT to_parent`.execute(owner)
        for (const table of ['parents', 'children']) await lift(owner, table)
        expect((await update()).numAffectedRows).toBe(1n)
        await expect(key()).rejects.toThrow(/violates foreign key constraint/)
        await owner.destroy()
        await superuser.destroy()
    })
})

describe('the owner pass refuses', () => {
    test("a backfill that reaches no row as a deployment's owner, and says how to fix it", async () => {
        const outcome = await passWith({ '1901_backfill': backfill })
        expectRefused(
            outcome,
            'migration 1901_backfill (its up) runs a statement that row-level security filters on "dockets"',
        )
        expect((outcome as Error).message).toContain('ALTER TABLE dockets NO FORCE ROW LEVEL SECURITY')
        expect((outcome as Error).message).toContain('rlsMigrationExceptions')
    })

    test('the same through the Data API, with a parameter, whose type the driver asks for first', async () => {
        const up = async (db: Db) => {
            await sql`UPDATE dockets SET label = ${'untitled'} WHERE label = ${''}`.execute(db)
        }
        expectRefused(
            await passWith({ '1901_relabel': { up } }, {}, 'data-api'),
            'migration 1901_relabel (its up) runs a statement that row-level security filters on "dockets"',
        )
    })

    const deletes = async (db: Db) => {
        await sql`DELETE FROM dockets WHERE status = 'void'`.execute(db)
    }

    test('a DELETE in a down', async () => {
        expectRefused(
            await passWith({ '1901_void': { up: async () => {}, down: deletes } }),
            'migration 1901_void (its down)',
        )
    })

    // Both transports: each down has a savepoint, which each driver makes its own way.
    test.for(['pg', 'data-api'] as const)(
        'a DELETE in a down older than ones that fail for reasons of their own, through %s',
        async (through) => {
            const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
            onTestFinished(() => warned.mockRestore())
            const more: Record<string, Migration> = {
                '1901_void': { up: async () => {}, down: deletes },
                '1902_statement': {
                    up: async () => {},
                    down: async (db) => {
                        await sql`DROP TABLE never_made`.execute(db)
                    },
                },
                '1903_irreversible': { up: async () => {}, down: () => Promise.reject(new Error('irreversible')) },
            }
            const outcome = await passWith(more, {}, through)
            expectRefused(outcome, 'migration 1901_void (its down)')
            expect((outcome as Error).message).toContain('failing: 1903_irreversible, 1902_statement.')
            expect(downsWarned(warned)).toEqual([
                expect.stringMatching(/migration 1903_irreversible failed.*irreversible/),
                expect.stringMatching(/migration 1902_statement failed.*never_made/),
            ])
        },
    )

    test("a down that ends the pass's transaction, by name and with its own error", async () => {
        const down = async (db: Db) => {
            await sql`COMMIT`.execute(db)
            throw new Error('mine')
        }
        const outcome = await passWith({ '1901_commits': { up: async () => {}, down } })
        expect(outcome).toMatchObject({
            message: expect.stringContaining('the down of migration 1901_commits failed'),
            cause: expect.objectContaining({ message: 'mine' }),
        })
    })

    test('a refusal a down throws again as the cause of an error of its own', async () => {
        const down = (db: Db) =>
            deletes(db).catch((cause: unknown) => {
                throw new Error('cleanup failed', { cause })
            })
        expectRefused(await passWith({ '1901_void': { up: async () => {}, down } }), 'filters on "dockets"')
    })

    /** An `UPDATE` the policies filter, whose refusal the migration catches, back to a savepoint of its own. */
    const swallows = async (db: Db) => {
        await sql`SAVEPOINT mine`.execute(db)
        await sql`UPDATE dockets SET label = label`.execute(db).catch(() => sql`ROLLBACK TO SAVEPOINT mine`.execute(db))
    }

    // Both transports: the refusal is read off the connection, and each driver has its own.
    test.for(['pg', 'data-api'] as const)(
        'a refusal the migration catches and rolls back to a savepoint, through %s',
        async (through) => {
            expectRefused(
                await passWith({ '1901_swallows': { up: swallows } }, {}, through),
                'migration 1901_swallows (its up) runs a statement that row-level security filters on "dockets"',
            )
            expectRefused(
                await passWith({ '1901_swallows': { up: async () => {}, down: swallows } }, {}, through),
                'migration 1901_swallows (its down) runs a statement that row-level security filters on "dockets"',
            )
        },
    )

    test('a refusal the migration catches with no savepoint, by its table and not by what Postgres says next', async () => {
        const up = async (db: Db) => {
            await sql`UPDATE dockets SET label = label`.execute(db).catch(() => undefined)
            await sql`SELECT 1`.execute(db)
        }
        expectRefused(await passWith({ '1901_carries_on': { up } }), 'filters on "dockets"')
    })

    /** A function that runs with the policies applied whatever the migration's setting, called once. */
    const shields = async (db: Db) => {
        await sql`CREATE FUNCTION relabel() RETURNS void LANGUAGE sql SET row_security = 'yes'
            AS 'UPDATE public.dockets SET label = label'`.execute(db)
        await sql`SELECT relabel()`.execute(db)
    }

    test('a function whose own settings turn the policies back on, by its signature', async () => {
        const outcome = await passWith({ '1901_shields': { up: shields } })
        expectRefused(outcome, 'migration 1901_shields (its up) leaves relabel() with row_security on')
        expect((outcome as Error).message).toContain('rlsMigrationExceptions')
    })

    test('a foreign key added between tables with FORCE, until it is lifted on both', async () => {
        const up = async (db: Db) => {
            await addKey(db)
        }
        expectRefused(await passWith({ '1901_key': { up } }), 'migration 1901_key (its up)')
        const half = async (db: Db) => {
            await lift(db, 'docket_stamps')
            await addKey(db)
        }
        expectRefused(await passWith({ '1901_key': { up: half } }), 'filters on "dockets"')
    })

    test('a migration that turns the setting back on itself', async () => {
        const up = async (db: Db) => {
            await sql`SET LOCAL row_security = on`.execute(db)
            await sql`UPDATE dockets SET label = label`.execute(db)
        }
        expectRefused(await passWith({ '1901_on': { up } }), 'migration 1901_on (its up) ended with row_security on')
    })

    test('a transport that ran the migrations from anywhere but the registry it was handed', async () => {
        const admin = server.connectAsSuperuser(server.maintenanceDatabase)
        const run = runOwnerPass(
            {
                admin,
                superuser: server.superuser,
                maintenanceDatabase: server.maintenanceDatabase,
                connect: (login) => server.connect(login),
                migrate: (db) => migrateRegistryToLatest(db, migrations),
            },
            expect,
        )
        await expect(run).rejects.toThrow(/did not run from the registry .*0001_tenants/)
        await admin.destroy()
    })
})

/** Everything the pass lets by, in one run: each is a migration of its own, so a refusal names the one that met it. */
const right: Record<string, Migration> = {
    '1901_lifted': {
        async up(db) {
            await addTouched(db)
            await lift(db, 'dockets')
            await sql`UPDATE dockets SET touched_at = created_at`.execute(db)
            await force(db, 'dockets')
        },
        async down(db) {
            await lift(db, 'dockets')
            await sql`DELETE FROM dockets WHERE touched_at IS NULL`.execute(db)
            await force(db, 'dockets')
            await dropTouched(db)
        },
    },
    // Never reached: there is no tenant. A loop's body, right or wrong, is not judged.
    '1902_loop': {
        async up(db) {
            await loopOverTenants.execute(db)
        },
    },
    '1903_function': {
        async up(db) {
            await sql`CREATE FUNCTION touch_dockets() RETURNS void LANGUAGE sql
                AS 'UPDATE public.dockets SET touched_at = now()'`.execute(db)
            await sql`REVOKE EXECUTE ON FUNCTION touch_dockets() FROM PUBLIC`.execute(db)
        },
        async down(db) {
            await sql`DROP FUNCTION touch_dockets()`.execute(db)
        },
    },
    '1905_key': {
        async up(db) {
            for (const table of ['docket_stamps', 'dockets']) await lift(db, table)
            await addKey(db)
            // Not kept: the fixture's proofs, which run next, stamp dockets that do not exist.
            await sql`ALTER TABLE docket_stamps DROP CONSTRAINT stamps_docket`.execute(db)
            for (const table of ['docket_stamps', 'dockets']) await force(db, table)
        },
    },
    '1904_one_tenant': {
        async up(db) {
            await sql`SELECT set_config('app.current_tenant', gen_random_uuid()::text, true)`.execute(db)
            await sql`UPDATE dockets SET touched_at = created_at`.execute(db)
        },
        async down(db) {
            await sql`DELETE FROM dockets`.execute(db)
        },
    },
    '1906_shielded': {
        async up(db) {
            await sql`CREATE FUNCTION count_dockets() RETURNS bigint LANGUAGE sql SET row_security = on
                AS 'SELECT count(*) FROM public.dockets'`.execute(db)
            await sql`REVOKE EXECUTE ON FUNCTION count_dockets() FROM PUBLIC`.execute(db)
        },
    },
    // Judged by what it adds: not by the function the named one above left. Its own refuses, as the migration does.
    '1907_loud': {
        async up(db) {
            await sql`CREATE FUNCTION first_docket() RETURNS uuid LANGUAGE sql SET row_security = off SET search_path = ''
                AS 'SELECT id FROM public.dockets LIMIT 1'`.execute(db)
            await sql`REVOKE EXECUTE ON FUNCTION first_docket() FROM PUBLIC`.execute(db)
        },
    },
    // Mends the named one's, and its down puts that back as it was.
    '1909_mends': {
        async up(db) {
            await sql`ALTER FUNCTION count_dockets() RESET row_security`.execute(db)
        },
        async down(db) {
            await sql`ALTER FUNCTION count_dockets() SET row_security = on`.execute(db)
        },
    },
    // An error of another kind is the migration's to catch.
    '1908_probes': {
        async up(db) {
            await sql`SAVEPOINT mine`.execute(db)
            await sql`SELECT * FROM never_made`.execute(db).catch(() => sql`ROLLBACK TO SAVEPOINT mine`.execute(db))
        },
    },
}
const named = {
    rlsMigrationExceptions: {
        '1904_one_tenant': 'sets the tenant it changes',
        '1906_shielded': 'counts nothing until a tenant is set',
    },
}

describe('the owner pass lets by', () => {
    test.for(['pg', 'data-api'] as const)(
        "a lifted FORCE, a loop over the tenants, a function's body, an error of another kind and named migrations, through %s",
        async (through) => {
            const warned = vi.spyOn(console, 'warn')
            onTestFinished(() => warned.mockRestore())
            // Null: the proofs ran after them, as app_user under the policies, which `row_security` left off would refuse.
            expect(await passWith(right, named, through)).toBeNull()
            expect(downsWarned(warned)).toEqual([])
        },
    )

    test('a down that fails for a reason of its own, with a warning that names it', async () => {
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
        onTestFinished(() => warned.mockRestore())
        const down = async (db: Db) => {
            await sql`DROP TABLE never_made`.execute(db)
        }
        expect(await passWith({ '1901_broken': { up: async () => {}, down } })).toBeNull()
        expect(warned.mock.calls.flat().join('\n')).toMatch(/the down of migration 1901_broken failed.*never_made/)
    })
})

test("no down of the framework's, or of the fixture's, runs a statement the policies filter", async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warned.mockRestore())
    const admin = server.connectAsSuperuser(server.maintenanceDatabase)
    await runOwnerPass(
        {
            admin,
            superuser: server.superuser,
            maintenanceDatabase: server.maintenanceDatabase,
            connect: (login) => server.connect(login),
            migrate: async (db: Kysely<DB>, registry) => {
                await migrateRegistryToLatest(db, registry)
                await refuseFilteredDowns(db, migrations, {}, () => true)
            },
        },
        expect,
    )
    await admin.destroy()
    expect(downsWarned(warned)).toEqual([])
})
