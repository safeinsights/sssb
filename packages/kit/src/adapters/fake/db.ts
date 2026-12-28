import { AsyncLocalStorage } from 'node:async_hooks'
import type { PGlite } from '@electric-sql/pglite'
import { Kysely, type Transaction } from 'kysely'
import { migrateToLatest } from '../../db/migrate'
import type { DB } from '../../db/schema'
import { seedDb } from '../../db/seed'
import { family, setWorldClock } from '../../db/family'
import type { DbPort, TenantWork } from '../../ports/db'
import { leaveWorld } from '../world-epoch'
import { worldNow } from './clock'
import { dataDir } from './data-dir'
import { fakeEmail } from './email'
import { openPglite, PGliteDialect, pgliteReady } from './pglite-dialect'
import { fakeStorage } from './storage'
import { demoWorldBudgetPlugin, exemptFromDemoWorldBound } from './world-budget'

// Survive Next dev hot-reload: keep the single pglite instance on globalThis. The raw client is
// cached alongside db/ready (not just derivable from `db`) so closeFakeDb() below can actually
// close it — Kysely's own PGliteDriver.destroy() is a no-op (see pglite-dialect.ts).
//
// Two handles, by who uses them. `__appFakeDb` is one world's: its pglite, and the Kysely that migrates and seeds it
// (`ready`). `__appFakeWorld` is the one every caller gets (`getDb()`, `withTenant`), for as long as the process lives:
// its dialect asks for the current world's pglite each time it takes the connection, once that world is ready, so a
// handle taken before a Simulator reset runs its queries on the world the reset made (`rewriteFakeWorld`). `turn` is
// the rewrite in flight, which `ready()` waits for. `closeFakeDb()` retires it: a handle taken before then refuses its
// queries rather than open whatever world the data directory names next.
interface SharedWorld {
    db: Kysely<DB>
    dialect: PGliteDialect
    turn?: Promise<void>
    retired: boolean
}
const globalStore = globalThis as unknown as {
    __appFakeDb?: { db: Kysely<DB>; ready: Promise<void>; client: PGlite }
    __appFakeWorld?: SharedWorld
}

/**
 * The Simulator's world clock: see `fakeDb.now` below.
 */
function worldInstant(): Date {
    try {
        const world = worldNow()
        const year = world.getUTCFullYear() // NaN for an Invalid Date, which fails both comparisons
        if (year >= 0 && year <= 9999) return world
    } catch {
        // an unreadable clock file: real time
    }
    return new Date()
}

/**
 * Makes the world clock the one the kit judges every expiry on (`family.currentTime()`). Called where the simulated
 * database is chosen (`adapters/index.ts`, in a simulated world only) and again whenever it is used, never when this
 * module loads, which the registry also does in a deployment.
 */
export function installWorldClock(): void {
    setWorldClock(worldInstant)
}

/** Whether the calling code is a world's seeder, whose own queries every other query waits for. */
const seeding = new AsyncLocalStorage<true>()

function instance() {
    installWorldClock()
    if (!globalStore.__appFakeDb) {
        // Persisted under .data so dev data survives restarts; delete .data/pglite to reset. A directory another
        // PostgreSQL major wrote fails here with what to do (`pgliteReady`).
        const directory = dataDir('pglite')
        const client = openPglite(directory)
        const dialect = new PGliteDialect(client)
        // A hosted demo's world has a size bound (./world-budget.ts): a full one runs no INSERT, UPDATE or MERGE.
        const db = new Kysely<DB>({ dialect, plugins: [demoWorldBudgetPlugin] })
        // Seeding is a FAKE-mode concern (real deployments migrate but never seed), so the fake
        // adapters are the natural place to hand the seeder the storage and email it needs to furnish
        // a world: an app's seeded attachments need bytes, and its opening state may include mail.
        const ready = pgliteReady(client, directory)
            // A fresh world must always open: a hosted demo's size bound (./world-budget.ts) never refuses these.
            .then(() => exemptFromDemoWorldBound(() => migrateToLatest(db)))
            // The fakes whatever the app declares (./declared.ts): a seed is the simulated world's own fixture, which a
            // deployment never runs, and a world that failed to boot over it would serve nothing at all. What it
            // stores under storage `none` is out of the app's reach, since the registry hands out the absent port.
            .then(() =>
                seeding.run(true, () =>
                    exemptFromDemoWorldBound(() => seedDb(db, { storage: fakeStorage, email: fakeEmail })),
                ),
            )
        globalStore.__appFakeDb = { db, ready, client }
    }
    return globalStore.__appFakeDb
}

/** The handle every caller gets: queries on the current world, each once that world is ready (see `globalStore`). */
function world(): SharedWorld {
    installWorldClock()
    if (!globalStore.__appFakeWorld) {
        const dialect = new PGliteDialect(async () => {
            if (shared.retired) {
                throw new Error(
                    'SSSB fake database: this handle was taken before closeFakeDb() closed the world; take a new one ' +
                        'with getDb()',
                )
            }
            const current = instance()
            await current.ready
            return current.client
        })
        const shared: SharedWorld = {
            db: new Kysely<DB>({ dialect, plugins: [demoWorldBudgetPlugin] }),
            dialect,
            retired: false,
        }
        globalStore.__appFakeWorld = shared
    }
    return globalStore.__appFakeWorld
}

/**
 * Closes the current world's pglite and drops it, so the next use opens the world on disk again. What the recorders
 * remember writing is forgotten too (../world-epoch.ts): the next world may be another directory's.
 */
async function closeWorld(): Promise<void> {
    const store = globalStore.__appFakeDb
    if (!store) return
    await store.ready.catch(() => {})
    await store.client.close().catch(() => {})
    delete globalStore.__appFakeDb
    leaveWorld()
}

/**
 * Closes the cached pglite client and drops the global cache. No-op if nothing has been created yet. Awaits `ready`
 * first so a migration/seed in flight always finishes before the client closes underneath it — its rejection is
 * swallowed (an already-failed migration shouldn't block the close) but never skipped. `client.close()`'s rejection is
 * swallowed too: this is the ONE step that must not leave the global cache stuck pointing at a client that failed to
 * close cleanly — a caller that can't drop its old pglite handle can never get a working fresh one either, since
 * `instance()` only re-creates when the cache slot is empty. Because `instance()` is lazy, the very next call
 * re-creates, re-migrates, and re-seeds a fresh pglite instance — no server restart needed.
 *
 * It is for a test leaving its world, and it retires every handle taken before it: one a test left running uses refuses
 * its queries, rather than open the world of whatever data directory comes next. `getDb()` then hands out a new one.
 * While the world is in use, rewrite it with `rewriteFakeWorld`, which closes it with no query running and opens the
 * new one before any query resumes.
 */
export async function closeFakeDb(): Promise<void> {
    const shared = globalStore.__appFakeWorld
    if (shared) {
        shared.retired = true
        delete globalStore.__appFakeWorld
    }
    await closeWorld()
}

/**
 * Rewrites the simulated world's files with its database closed (simulated-mode-only: the Simulator's reset, save and
 * restore, ./simulator-admin.ts, whose `rewrite` wipes or copies `.data`), and opens the new world before it answers.
 * It holds the world's one connection throughout (`PGliteDialect.exclusive`):
 *
 * - it starts once the query or transaction running has finished, so nothing is cut off by the close;
 * - every query asked for meanwhile, through `getDb()` or `withTenant`, by a handle taken before it or after, waits and
 *   then runs on the new world, migrated and seeded: a request that began on the old world carries on in the new one,
 *   and never meets one whose tables do not exist yet (42P01, safeinsights/sssb#1225), and `ready()` waits too;
 * - the new world is migrated and seeded before it answers, inside the rewrite's own turn, so the next request does not
 *   pay that work on the server's main thread (safeinsights/sssb#1224). A world that fails to open fails the rewrite,
 *   and every query after it, as at a dev server's start.
 */
export async function rewriteFakeWorld<T>(rewrite: () => T | Promise<T>): Promise<T> {
    const shared = world()
    // Refused at once, before it could take the place of the rewrite `ready()` is waiting for.
    if (shared.dialect.insideOpenTransaction()) return shared.dialect.exclusive(async () => rewrite())
    let finished!: () => void
    const turn = new Promise<void>((resolve) => (finished = resolve))
    shared.turn = turn
    try {
        return await shared.dialect.exclusive(async () => {
            await closeWorld()
            const result = await rewrite()
            await instance().ready
            return result
        })
    } finally {
        if (shared.turn === turn) delete shared.turn
        finished()
    }
}

/**
 * The current world, once it is ready: after any rewrite in flight, and every rewrite that starts while it waits. Inside
 * a `withTenant`, which holds the connection a rewrite waits for, the world is the one the transaction runs on, so it
 * waits for no rewrite. A transaction begun on `getDb()` is not marked, and a `ready()` inside it waits for a rewrite
 * queued behind it, which waits for it: use the `trx` it was handed.
 */
async function readyWorld(): Promise<void> {
    if (!world().dialect.insideOpenTransaction()) {
        for (let turn = world().turn; turn !== undefined; turn = world().turn) await turn
    }
    await instance().ready
}

export const fakeDb: DbPort = {
    // pglite is a Postgres transport: the family's isolation and the family's tenant scope.
    isolation: family.isolation,
    getDb() {
        // The app's seeder is handed this handle, and one that asks for it here gets the same: the shared one would wait for
        // the world to be ready, which it is once the seeder has finished.
        return seeding.getStore() ? instance().db : world().db
    },
    async ready() {
        await readyWorld()
    },
    async withTenant<T>(tenantId: string, fn: (trx: Transaction<DB>) => Promise<T>, work?: TenantWork): Promise<T> {
        const { db, dialect } = world()
        // Marked, so that a nested `withTenant` or `getDb()` read throws instead of waiting on itself forever. The
        // transaction takes the connection once the world is ready (`world`).
        return family.runWithTenant(db, tenantId, (trx) => dialect.insideTransaction(() => fn(trx)), work)
    },
    async migrateToLatest() {
        await readyWorld()
    },
    /**
     * The Simulator's world clock (real time plus the offset a demo advanced), so audit rows follow it. Total on
     * purpose: a hand-edited or corrupt `.data/simulator/clock.json`, or an offset past the Date range, must cost
     * the demo its clock and not the app its audit writes (a route that has already committed would answer 500
     * with no audit row), so anything but an instant Postgres can store falls back to real time. A valid JS Date
     * is not enough: past year 9999 (or before year 0) `toISOString()` prints an extended-year string, which
     * a timestamptz column rejects.
     */
    now: worldInstant,
}
