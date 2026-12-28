import { type Kysely, sql } from 'kysely'
import type { Migration } from 'kysely/migration'
import type { RlsMigrationExceptions } from './rls-proofs'
import type { DB } from './schema'

/**
 * THE MIGRATIONS' HALF OF THE OWNER PASS (./owner-pass.ts, safeinsights/sssb#1334): a statement of a migration that
 * row-level security would filter fails, where a deployment runs it over no row and says nothing.
 *
 * Why. `FORCE ROW LEVEL SECURITY`, which every tenant table has, binds the table's owner. A deployment's migrating role
 * is an ordinary owner, and a migration sets no tenant, so the policy shows an `UPDATE` or a `DELETE` no rows: it changes
 * none, with no error. A foreign key added to a forced table is the same fault: Postgres checks the rows already there
 * with a query of the owner's, which finds none, and marks the constraint valid whatever they hold (measured on
 * Postgres 18.4). Every other gate migrates empty tables, or as a superuser, whom no policy holds.
 *
 * How. With `row_security` off, Postgres REFUSES a statement a policy would filter, rather than filtering it, and it does
 * so when it plans the statement: an empty table refuses too, so the gate needs no row. Each migration runs with it off,
 * for its transaction alone, and it is on again before the next one and before the proofs, which need the policies
 * applied. Never set it in the migrator a deployment runs (./migrate.ts): it would stop a migration that is right,
 * because it sets each tenant in turn.
 *
 * What it does not see: a statement the migration never reaches on an empty database (the body of a loop over the
 * tenants, of which there are none, right or wrong; a branch on what a table holds; a trigger or a function that runs
 * once a row), and a refusal the migration catches and does not throw again (plpgsql's
 * `EXCEPTION`, or a `catch` that rolls back to a savepoint).
 *
 * `check_function_bodies` goes off with it: creating a function in the SQL language plans its body, which would refuse
 * one that names a forced table though the migration never runs it. The superuser's passes migrate with it on.
 */

/** Framework migrations are numbered 0001-0999 and the app's 1001 and up (./migrate.ts). */
const isAppMigration = (name: string) => name >= '1000'

/** Where an app names its migration exceptions, as every message says it. */
const EXCEPTIONS_HOME = 'the rlsMigrationExceptions export of src/app-config/db/rls-proofs.ts'

/**
 * The migration exceptions an app's `@sssb/app-config/db/rls-proofs` module names: its `rlsMigrationExceptions`,
 * checked, or none when it exports none (read as `policyExceptionsOf`, ./rls-coverage.ts, reads its sibling). Each entry
 * is the name of one of the app's migrations in `registry`, then the reason.
 */
export function migrationExceptionsOf(seam: object, registry: Record<string, Migration>): RlsMigrationExceptions {
    if (!('rlsMigrationExceptions' in seam)) return {}
    const raw = seam.rlsMigrationExceptions
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error(`rlsMigrationExceptions must be an object (${EXCEPTIONS_HOME})`)
    }
    const checked: Record<string, string> = {}
    for (const [name, reason] of Object.entries(raw)) {
        if (!isAppMigration(name) || !Object.hasOwn(registry, name)) {
            throw new Error(`rlsMigrationExceptions: ${JSON.stringify(name)} is not one of the app's migrations`)
        }
        if (typeof reason !== 'string' || reason.trim() === '') {
            throw new Error(`rlsMigrationExceptions: ${name} needs its reason`)
        }
        checked[name] = reason
    }
    return checked
}

/** A migration's statement that row-level security would have filtered. */
export class FilteredMigrationError extends Error {
    override readonly name = 'FilteredMigrationError'
}

/** Postgres's refusal under `row_security = off`, in either transport's error, with the table it names. */
const REFUSAL = /query would be affected by row-level security policy for table "([^"]+)"/

/** The table a refusal names, in the error or in what it says caused it: a migration may wrap one in its own. */
function refusedTable(error: unknown): string | undefined {
    const seen = new Set<unknown>()
    for (let at = error; at !== undefined && at !== null && !seen.has(at);) {
        seen.add(at)
        const table = REFUSAL.exec(at instanceof Error ? at.message : String(at))?.[1]
        if (table !== undefined) return table
        at = at instanceof Error ? at.cause : undefined
    }
    return undefined
}

function filtered(name: string, direction: 'up' | 'down', table: string, cause: unknown): FilteredMigrationError {
    return new FilteredMigrationError(
        `migration ${name} (its ${direction}) runs a statement that row-level security filters on "${table}". On a ` +
            "deployment the migrating role is the table's owner, FORCE ROW LEVEL SECURITY holds it, and a migration " +
            'has no tenant: an UPDATE, a DELETE or a SELECT reaches no row and reports no error, an INSERT is refused, ' +
            'and a foreign key is marked valid without its rows being checked. In the migration, lift FORCE around the ' +
            `statement (for a foreign key, on both tables that have it): ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY; the statement; ` +
            `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY. Leave a migration that has already run on a deployment as ` +
            'it is: if it is right because it sets each tenant itself, or a later migration repairs what it missed, ' +
            `name it with that reason in ${EXCEPTIONS_HOME}. SSSB's guide, the data topic, has both.`,
        { cause },
    )
}

/** Both settings, for the rest of the transaction. Literals, so the Data API driver has no parameter type to ask for. */
const REFUSING = sql`SELECT set_config('row_security', 'off', true), set_config('check_function_bodies', 'off', true)`
const FILTERING = sql`SELECT set_config('row_security', 'on', true), set_config('check_function_bodies', 'on', true)`

async function refusing(
    db: Kysely<DB>,
    name: string,
    direction: 'up' | 'down',
    run: () => Promise<void>,
): Promise<void> {
    await REFUSING.execute(db)
    try {
        await run()
    } catch (error) {
        const table = refusedTable(error)
        throw table === undefined ? error : filtered(name, direction, table, error)
    }
    // Still off: so it was off for the statements above, which a run outside a transaction would not have shown.
    const { rows } = await sql<{ setting: string }>`SELECT current_setting('row_security') AS setting`.execute(db)
    if (rows[0]?.setting !== 'off') {
        throw new FilteredMigrationError(
            `migration ${name} (its ${direction}) ended with row_security on, so its statements were not checked: ` +
                `leave the setting alone, and name a migration that needs the policies applied in ${EXCEPTIONS_HOME}.`,
        )
    }
    await FILTERING.execute(db)
}

/**
 * `registry` with every migration's `up` run under the gate, but for the excepted ones, and `ran`: the names that went
 * through it, so that the pass can tell a transport that migrated some other way.
 */
export function refusingFilteredStatements(
    registry: Record<string, Migration>,
    exceptions: RlsMigrationExceptions,
): { registry: Record<string, Migration>; ran: string[] } {
    const ran: string[] = []
    const gated = Object.entries(registry).map(([name, migration]): [string, Migration] => [
        name,
        {
            ...migration,
            up: async (db) => {
                ran.push(name)
                if (Object.hasOwn(exceptions, name)) return migration.up(db)
                await refusing(db, name, 'up', () => migration.up(db))
            },
        },
    ])
    return { registry: Object.fromEntries(gated), ran }
}

/**
 * Runs the `down` of each of the app's migrations, newest first, under the gate, in one transaction that is always
 * rolled back. SSSB never runs an app's `down`, so nothing else says that its `DELETE` would reach no row.
 *
 * Only that is judged. A `down` that fails any other way (one that throws because it cannot be undone, say) is not this
 * gate's to fail: it is taken back to its savepoint, a warning names it, and the older ones still run, over the schema it
 * left. A migration without a `down` is passed over, as Kysely passes over it.
 */
export async function refuseFilteredDowns(
    db: Kysely<DB>,
    registry: Record<string, Migration>,
    exceptions: RlsMigrationExceptions,
    /** Which migrations; the app's own when omitted. SSSB's contract tests hand it the framework's too. */
    which: (name: string) => boolean = isAppMigration,
): Promise<void> {
    const trx = await db.startTransaction().execute()
    const failed: string[] = []
    try {
        for (const name of Object.keys(registry).filter(which).sort().reverse()) {
            const migration = registry[name]!
            if (!migration.down) continue
            const saved = await trx.savepoint('sssb_down').execute()
            const down = () => migration.down!(saved)
            try {
                await (Object.hasOwn(exceptions, name) ? down() : refusing(saved, name, 'down', down))
                await saved.releaseSavepoint('sssb_down').execute()
            } catch (error) {
                if (error instanceof FilteredMigrationError) {
                    if (failed.length === 0) throw error
                    throw new FilteredMigrationError(
                        `${error.message} (Judged over the schema that newer downs left by failing: ${failed.join(', ')}.)`,
                        { cause: error },
                    )
                }
                failed.push(name)
                try {
                    await saved.rollbackToSavepoint('sssb_down').execute()
                } catch {
                    throw new Error(
                        `the down of migration ${name} failed, and it had ended the owner pass's transaction`,
                        {
                            cause: error,
                        },
                    )
                }
                console.warn(
                    `SSSB owner pass: the down of migration ${name} failed, so it was not checked to its end for ` +
                        `statements row-level security filters: ${error instanceof Error ? error.message : String(error)}`,
                )
            }
        }
    } finally {
        // What failed above is the error to show, and a connection that cannot roll back has rolled back by ending.
        await trx
            .rollback()
            .execute()
            .catch((error: unknown) => console.warn(`SSSB owner pass: rolling the downs back failed: ${String(error)}`))
    }
}
