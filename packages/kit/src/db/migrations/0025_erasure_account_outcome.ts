import { Kysely, sql } from 'kysely'

/**
 * What an erasure's provider half did to the person's account (safeinsights/sssb#101, review item A-4): the answer of
 * the auth port's `deleteAccount` on the erasure's first pass, `deleted`, `kept` or `absent`, so the settle pass can
 * record it in the `personal-data.erased` event's detail 15 minutes later; `unknown` from just before the first call
 * until an answer that says more is written, and kept where none can (a call that failed or was cut off may have
 * deleted the account, which a later call then finds `absent`). NULL on an export, on an erasure whose first pass has
 * not reached step 6, and on one replayed after a backup restore from before that (the replay skips the provider's
 * half). It names no person. The grant is unchanged: table-level grants cover columns added later (as in
 * 0014, 0016 and 0017).
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`
        ALTER TABLE personal_data_requests ADD COLUMN account_outcome text
        CONSTRAINT personal_data_requests_account_outcome_check
        CHECK (account_outcome IS NULL OR account_outcome IN ('deleted', 'kept', 'absent', 'unknown'))
    `.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`ALTER TABLE personal_data_requests DROP COLUMN account_outcome`.execute(db)
}
