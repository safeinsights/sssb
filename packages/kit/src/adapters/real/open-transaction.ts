/**
 * What both transports say of a connection that comes back with its transaction still open. Kysely releases one so when
 * the work throws ANOTHER transaction's `AbortedTransactionError` or `CommittedTransactionError` (a `withTenant` inside
 * a `withTenant`, a finished `trx` used again): it takes that for this transaction's end, and sends no rollback. Each
 * transport then ends the transaction itself, at release: ./db.ts (`leftInTransaction`) by closing the connection,
 * ./rds-data-dialect.ts (`releaseConnection`) by the rollback Kysely did not send. Its own module, so that neither
 * loads the other's driver.
 */
export function warnOpenTransaction(outcome: string): void {
    console.warn(
        `SSSB db: a connection came back with its transaction still open, so ${outcome}: look for a withTenant inside ` +
            'another, or a trx used after its transaction ended',
    )
}
