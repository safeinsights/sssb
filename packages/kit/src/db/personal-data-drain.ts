import type { DbPort } from '../ports/db'
import {
    beforeDeadline,
    type DrainBudget,
    type DrainLeft,
    drainFairly,
    listingLimit,
    resolveDrainBudget,
} from './drain-budget'
import type { PersonalDataRequestState } from './personal-data'

/**
 * The scheduled tick's personal-data drain (safeinsights/sssb#101): it starts every erase request that is due, in
 * every tenant, bounded and fair across tenants as the tick's other drains are (./drain-budget.ts). Export requests
 * are not its business yet.
 *
 * What runs a request is injected (`run`: the service's `runPersonalDataRequest`,
 * `@sssb/kit/server-lib/personal-data`), as `runDueDeliveries` takes its dispatch, so this module stays in the db
 * layer. A request is due when its `next_run_at` has passed: a held request's is its `hold_until` (the service sets
 * both), a running, blocked or settling one's is its backoff or its settle time. The run claims the request before it
 * works on it, so a request two overlapping ticks both list runs once.
 */

/** The states the drain starts a request from. */
const DUE_STATES: readonly PersonalDataRequestState[] = ['held', 'running', 'blocked', 'settling']

/** How one run ended, as the drain counts it. `failed`: a step threw, and the request is backed off. */
export type PersonalDataRunCount = 'ran' | 'failed'

/** What the drain did, and what it left. */
export interface PersonalDataDrainResult extends DrainLeft {
    /**
     * Requests a run moved on (blocked, still pending, settling, or done), announced (a hold its start never announced,
     * restarted), or found nothing to do with (`skipped`).
     */
    ran: number
    /** Requests whose run failed: each stays where it was, backed off, with its error code. */
    failed: number
}

/**
 * Starts every due erase request of every tenant, at most `budget.maxItems` of them and none after its deadline, one
 * tenant's in turn. A run that throws, which the service's own isolation should never let happen, counts as failed
 * and stops nothing: the request stays due and a later tick takes it again.
 */
export async function runDuePersonalDataRequests(
    db: DbPort,
    now: Date,
    run: (tenantId: string, requestId: string) => Promise<PersonalDataRunCount>,
    budget?: DrainBudget,
): Promise<PersonalDataDrainResult> {
    const limit = resolveDrainBudget(budget)
    const counts = { ran: 0, failed: 0 }
    if (!beforeDeadline(limit)) return { ...counts, deferred: 0, stoppedBy: 'time' }
    await db.ready()
    const tenants = await db.getDb().selectFrom('tenants').select('id').execute()
    const perTenant = listingLimit(limit)
    const left = await drainFairly(
        tenants,
        limit,
        (tenantId) =>
            db.withTenant(tenantId, (trx) =>
                trx
                    .selectFrom('personal_data_requests')
                    .select('id')
                    .where('tenant_id', '=', tenantId)
                    .where('kind', '=', 'erase')
                    .where('state', 'in', DUE_STATES)
                    .where('next_run_at', 'is not', null)
                    .where('next_run_at', '<=', now)
                    .orderBy('next_run_at', 'asc')
                    .orderBy('id', 'asc')
                    .$if(perTenant !== null, (qb) => qb.limit(perTenant ?? 0))
                    .execute(),
            ),
        (row) => row.id,
        async (row, tenantId) => {
            try {
                counts[await run(tenantId, row.id)] += 1
            } catch {
                counts.failed += 1
            }
        },
    )
    return { ...counts, ...left }
}
