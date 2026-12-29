import type { Kysely, Transaction } from 'kysely'
import { migrateToLatest } from '../../db/migrate'
import type { DB } from '../../db/schema'
import { family } from '../../db/family'
import type { DbPort, TenantWork } from '../../ports/db'

/** The most bytes the RDS Data API answers one statement with (`DbPort.maxAnswerBytes`): 1 MiB, by AWS's documentation. */
export const DATA_API_MAX_ANSWER_BYTES = 1024 * 1024

/**
 * One port shape for both transports: they differ in how SQL reaches Postgres, never in what it says. Its own module,
 * apart from the `pg` transport (./db.ts), so the Data API transport (./db-data-api.ts) shares it without loading `pg`.
 */
export function dbPortFor(db: Kysely<DB>): DbPort {
    return {
        isolation: family.isolation,
        getDb() {
            return db
        },
        async ready() {
            // Real databases are provisioned/migrated by the deploy pipeline, not lazily.
        },
        async withTenant<T>(tenantId: string, fn: (trx: Transaction<DB>) => Promise<T>, work?: TenantWork): Promise<T> {
            return family.runWithTenant(db, tenantId, fn, work)
        },
        async migrateToLatest() {
            await migrateToLatest(db)
        },
    }
}
