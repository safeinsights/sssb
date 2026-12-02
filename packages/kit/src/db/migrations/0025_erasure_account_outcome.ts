import { Kysely, sql } from 'kysely'

/**
 * Two columns of an erasure's run (safeinsights/sssb#101), on the one table this touches.
 *
 * `account_outcome`: what an erasure's provider half did to the person's account (review item A-4): the answer of the
 * auth port's `deleteAccount` on the erasure's first pass, `deleted`, `kept` or `absent`, so the settle pass can record
 * it in the `personal-data.erased` event's detail 15 minutes later; `unknown` from just before a call that may delete
 * the account until an answer that says more is written, and kept where none can (a call that failed or was cut off
 * may have deleted the account, which a later call then finds `absent`). NULL on an export, on an erasure whose first
 * pass has not reached step 6, and on one replayed after a backup restore from before that (the replay skips the
 * provider's half). It names no person.
 *
 * `step3_done`: how far the current pass's step 3 got, so a run released at its deadline (or failing) mid-step goes on
 * where it stopped rather than asking the provider again from the start: one `<team slug> <address>` per invitation
 * revocation finished in this pass. Written as calls finish, fenced on the run's claim; cleared when the request moves
 * to `settling` (the settle pass runs step 3 in full) and to `done`. It holds the person's addresses only while the
 * request holds them in `subject_emails`.
 *
 * The grant is unchanged: table-level grants cover columns added later (as in 0014, 0016 and 0017). It names the one
 * table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`
        ALTER TABLE personal_data_requests ADD COLUMN account_outcome text
        CONSTRAINT personal_data_requests_account_outcome_check
        CHECK (account_outcome IS NULL OR account_outcome IN ('deleted', 'kept', 'absent', 'unknown'))
    `.execute(db)
    await sql`ALTER TABLE personal_data_requests ADD COLUMN step3_done text[]`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`ALTER TABLE personal_data_requests DROP COLUMN step3_done`.execute(db)
    await sql`ALTER TABLE personal_data_requests DROP COLUMN account_outcome`.execute(db)
}
