import type { Transaction } from 'kysely'
import type { DB } from './schema'
import { family } from './family'

/**
 * The lock every mint of a person's personal API tokens takes in their tenant, each of their login approvals, and
 * `revokePersonalTokensIn` (`family.lockKey`; safeinsights/sssb#1075, #1124): one person's, across their teams, so a
 * revocation of every team's tokens waits for no fewer mints than it must. The tenant's uuid first, in lower case as
 * the lookups give it, so the free-form user id cannot make two keys read alike.
 */
export function personalTokenLockKey(tenantId: string, userId: string): string {
    return `sssb.personal-token-person ${tenantId.toLowerCase()} ${userId}`
}

/**
 * How long a mint, a command-line approval and a device-login approval wait for the person's lock before they answer
 * `late` (safeinsights/sssb#1143): ten seconds, well under the shortest time limit a server may have (30 s,
 * `params.server.timeoutSeconds`), so the route still answers 503 in time (on the RDS Data API, a throttled rollback
 * after it may add the resume budget, 18 s by default: docs/decisions/2026-12-22-wave7-review.md), and as long as a frozen holder of the lock may
 * sit idle before Postgres cuts it off (`family.lockKey`). An app's transaction that holds the lock longer
 * (`revokePersonalTokensIn` then a slow step) makes them `late`, and the person tries again.
 */
export const PERSONAL_TOKEN_LOCK_WAIT_MS = 10_000

/**
 * Takes the person's lock for a mint or an approval: the first statement after the tenant scope's own, bounding the
 * transaction's idle time and its lock waits (`family.lockKey` with `waitMs`). A wait past `waitMs` throws SQLSTATE
 * 55P03, which {@link personalTokenLockTimedOut} reads, and the caller answers `late`.
 */
export async function lockPersonForTokens(
    trx: Transaction<DB>,
    tenantId: string,
    userId: string,
    waitMs: number = PERSONAL_TOKEN_LOCK_WAIT_MS,
): Promise<void> {
    await family.lockKey(trx, personalTokenLockKey(tenantId, userId), { waitMs })
}

/**
 * Whether `error` is a lock wait that ran out (SQLSTATE 55P03, `lock_not_available`), as either driver throws it:
 * node-postgres puts the SQLSTATE on its error, and the RDS Data API's codec on its own (`RdsDataDatabaseError`), read
 * from the message where no SQLState comes back. Only the error itself is read, never a `cause`: the Data API's own
 * error carries none that says, and the emulator's, which does, must not let the codec off.
 */
export function personalTokenLockTimedOut(error: unknown): boolean {
    return error instanceof Error && (error as { code?: unknown }).code === '55P03'
}

/** What a test may change: how long a mint or an approval waits for the person's lock (a contract proof's short bound). */
export interface PersonLockOptions {
    /** Milliseconds; {@link PERSONAL_TOKEN_LOCK_WAIT_MS} when left out. */
    lockWaitMs?: number
}
