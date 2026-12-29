import type { Kysely, Transaction } from 'kysely'
import type { DB } from '../db/schema'

/**
 * How a database adapter keeps one tenant's rows from another's (ADR-0015, second addendum, point 3).
 *
 * - `'rls'`: row-level security. Every tenant table's policy compares `tenant_id` with the tenant `withTenant` set for
 *   the transaction, under a role that cannot bypass it, proven by the isolation proof suite on pglite and on real
 *   Postgres (ADR-0004). Every transport SSSB ships declares it.
 *
 * Other arrangements (a database per tenant, a single-tenant deployment, an unenforced filter chosen by name) join this
 * union with the database family that has the mechanism and the proofs for them, never before: a declared guarantee
 * with nothing behind it is not allowed.
 */
export type DbIsolation = 'rls'

/**
 * Work a data function of SSSB's runs ALONGSIDE its own write, in the same tenant transaction and after the write, so
 * both commit or neither does: the mutation's audit row (`recordAuditEventIn`, `@sssb/kit/db/audit`), a row of the
 * app's own. Use only the `trx` it is handed. What it throws rolls the write back. It must not open a transaction of
 * its own (`db.withTenant`, anything that takes `db` and opens one): the fake database refuses that, and on real
 * Postgres it would commit separately.
 */
export type Alongside<Result> = (trx: Transaction<DB>, result: Result) => Promise<void>

/** How `withTenant` is to run its work. */
export interface TenantWork {
    /**
     * The work only READS, and each of its statements stands alone. A write is refused, by every adapter: a statement that
     * is not a read before it is sent (`NotAReadError`, `../db/reads-only`), and one that writes some other way, a locking
     * read included, by the database. The text is still trusted: on `pg`, one of several statements can commit and then
     * write, as in any `withTenant`.
     *
     * In exchange the adapter owes the statements no shared transaction. Over the RDS Data API each is then one call, where
     * a transaction adds three; `pg` and the simulated database still run them in one. So count on nothing passing from one
     * to the next: each may have its own `now()`, and a lock or a setting ends with the statement
     * that made it. Statements started together (`Promise.all`) may run together.
     */
    readonly readOnly?: boolean
}

/**
 * Database port (ADR-0002, ADR-0004). All tenant-scoped access goes through withTenant, which
 * runs fn inside a transaction whose first statements set the app_user role and tenant context —
 * RLS does the enforcement, not query discipline. (Read-only work over the RDS Data API sets both for the run of each
 * statement instead: `TenantWork`.) The raw db handle is for tenant-less tables
 * and infrastructure work only.
 */
export interface DbPort {
    /**
     * The tenant isolation this adapter gives, declared rather than implied. Required: an adapter that does not say
     * how it isolates tenants is not one SSSB can make a promise about. A test double states the guarantee of the
     * adapter it stands in for (`'rls'` for any of SSSB's).
     */
    readonly isolation: DbIsolation
    /**
     * The most bytes one statement may answer with, where the transport has such a limit: the RDS Data API's 1 MiB. Absent
     * where it has none. A read that must be complete, however much there is, is cut to it (`../db/rows-in-pages`).
     */
    readonly maxAnswerBytes?: number
    getDb(): Kysely<DB>
    withTenant<T>(tenantId: string, fn: (trx: Transaction<DB>) => Promise<T>, work?: TenantWork): Promise<T>
    /** Resolves once the database is usable (fake: migrated + seeded). Await before raw getDb reads. */
    ready(): Promise<void>
    /** Applies pending migrations (dev boot, tests, and the migrator Lambda all share this). */
    migrateToLatest(): Promise<void>
    /**
     * The instant to stamp on a row whose time the FRAMEWORK writes (today only the audit trail's `at`,
     * `recordAuditEvent` and `recordAuditEventIn`), when the database's own clock is not the world's.
     *
     * The fake database sets it to the Simulator's world clock, so a demo that advances time sees new events
     * dated in that time. A real adapter must leave it undefined: the database's own clock is then the only one, and
     * nothing a caller passes can set an audit row's time. It is a property of the PORT, not an argument of
     * `recordAuditEvent`, for exactly that reason: there is no `at` for a route to supply or forge.
     */
    now?(): Date
}
