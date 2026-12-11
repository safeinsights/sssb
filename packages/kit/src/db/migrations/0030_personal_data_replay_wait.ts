import type { Kysely } from 'kysely'

/**
 * One column of an erasure's run (safeinsights/sssb#379), on the one table this touches.
 *
 * `replay_waiting_since`: when the run first left the request to the replay after a backup restore (`last_error`
 * `erase.replay`), kept while it waits, so the run can tell the tenant's operators once it has waited a day. Such a wait
 * spends no attempt and leaves the request due at once, so neither `attempts` nor `next_run_at` can say how long it has
 * lasted. Once the replay resumes the request (which changes its `last_error`), the value is stale and read as no wait,
 * so a later wait starts anew; an operator's pause and resume in between changes nothing, and the wait keeps its start. NULL until a run first leaves the request to the replay. It names
 * no person.
 *
 * The grant is unchanged: table-level grants cover columns added later (as in 0025). It names the one table it touches
 * (the order-independence rule in ./index.ts), through Kysely's schema builder, so it writes no engine SQL of its own
 * (the database family fence, `tests/lint/db-family-fence.test.ts`).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema.alterTable('personal_data_requests').addColumn('replay_waiting_since', 'timestamptz').execute()
}

export async function down(db: Kysely<any>): Promise<void> {
    await db.schema.alterTable('personal_data_requests').dropColumn('replay_waiting_since').execute()
}
