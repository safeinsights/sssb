/**
 * What every database adapter says of a connection that comes back with its transaction still open. Kysely releases one so when
 * the work throws ANOTHER transaction's `AbortedTransactionError` or `CommittedTransactionError` (a `withTenant` inside
 * a `withTenant`, a finished `trx` used again): it takes that for this transaction's end, and sends no rollback. Each
 * then ends the transaction itself, at release: ./real/db.ts (`leftInTransaction`) by closing the connection,
 * ./real/rds-data-dialect.ts and ./fake/pglite-dialect.ts (`releaseConnection`) by the rollback Kysely did not send. Its
 * own module, so that none loads another's driver, and here, since a fake never imports ./real.
 */
export function warnOpenTransaction(outcome: string): void {
    console.warn(
        `SSSB db: a connection came back with its transaction still open, so ${outcome}: look for a withTenant inside ` +
            'another, or a trx used after its transaction ended',
    )
}
