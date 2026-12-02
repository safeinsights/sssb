import type { DbPort } from '../ports/db'
import {
    beforeDeadline,
    type DrainBudget,
    type DrainLeft,
    drainFairly,
    listingLimit,
    resolveDrainBudget,
} from './drain-budget'
import { type PersonalDataRequestKind, type PersonalDataRequestState } from './personal-data'
import { ERASING_STATES } from './personal-data-export'

/**
 * The scheduled tick's personal-data drain (safeinsights/sssb#101): it starts every request that is due, an erasure or
 * an export, in every tenant, bounded and fair across tenants as the tick's other drains are (./drain-budget.ts).
 *
 * What runs a request is injected (`run`: the service's `runPersonalDataRequest`,
 * `@sssb/kit/server-lib/personal-data`), as `runDueDeliveries` takes its dispatch, so this module stays in the db
 * layer. A request is due when its `next_run_at` has passed: a held erasure's is its `hold_until` (the service sets
 * both), a running, blocked or settling one's is its backoff or its settle time; an export asked for is due at once, a
 * running one at its backoff, a done one at its copy's expiry, a blocked one 7 days after it blocked (to be cancelled),
 * and an ended (`cancelled`, `expired`) one at its cleanup run, until that has confirmed its copies gone. The run claims
 * the request before it works on it, so a request two overlapping ticks both list runs once.
 *
 * The tick calls it twice, a kind at a time (`kinds`, which every caller names), around the replay after a backup
 * restore (../server-lib/personal-data-tick.ts, safeinsights/sssb#388): erasures before the replay, exports after it,
 * so an export a restore brought back meets the erasure the replay has just reopened and is cancelled, never built.
 * The export half lists an export to make (`requested`, `running`) only in a tenant the replay covered
 * (`buildExportsIn`), and a `done` export whose person has an erasure open even before its copy's time is up (its run
 * expires it).
 */

/** The states the drain starts an erasure from. */
const DUE_STATES: readonly PersonalDataRequestState[] = ['held', 'running', 'blocked', 'settling']

/**
 * The states the drain starts an export from: one to make; a done one whose copy is to be deleted; a blocked one nobody
 * asked for again in time, to be cancelled; and a cancelled or expired one, due for its cleanup run until that has
 * confirmed its copies gone.
 */
const EXPORT_DUE_STATES: readonly PersonalDataRequestState[] = [
    'requested',
    'running',
    'done',
    'blocked',
    'cancelled',
    'expired',
]

/** How one run ended, as the drain counts it. `failed`: a step threw, and the request is backed off. */
export type PersonalDataRunCount = 'ran' | 'failed'

/** What the drain did, and what it left. */
export interface PersonalDataDrainResult extends DrainLeft {
    /**
     * Requests a run moved on (blocked, still pending, settling, or done; an export made, blocked, cancelled, expired or
     * cleaned up),
     * announced (a hold its start never announced, restarted), or found nothing to do with (`skipped`).
     */
    ran: number
    /** Requests whose run failed: each stays where it was, backed off, with its error code. */
    failed: number
}

/** The export states that make a copy: listed only in a tenant the export half may build in. */
const EXPORT_BUILD_STATES: readonly PersonalDataRequestState[] = ['requested', 'running']

/**
 * Starts every due request of every tenant, of the `kinds` given, at most `budget.maxItems` of them and none after its
 * deadline, one tenant's in turn. With `buildExportsIn`, an export to make (`requested`, `running`) is listed only in
 * those tenants; every other due export is listed in every tenant. A `done` export whose person has an erasure open is
 * listed before its copy's time is up. A run that throws, which the service's own isolation should never let happen,
 * counts as failed and stops nothing: the request stays due and a later tick takes it again.
 */
export async function runDuePersonalDataRequests(
    db: DbPort,
    now: Date,
    run: (tenantId: string, requestId: string) => Promise<PersonalDataRunCount>,
    budget: DrainBudget | undefined,
    kinds: readonly PersonalDataRequestKind[],
    options: { buildExportsIn?: ReadonlySet<string> | undefined } = {},
): Promise<PersonalDataDrainResult> {
    const limit = resolveDrainBudget(budget)
    const exportStates = (tenantId: string) =>
        options.buildExportsIn === undefined || options.buildExportsIn.has(tenantId)
            ? EXPORT_DUE_STATES
            : EXPORT_DUE_STATES.filter((state) => !EXPORT_BUILD_STATES.includes(state))
    const due = (tenantId: string) => [
        ...(kinds.includes('erase') ? [{ kind: 'erase' as const, states: DUE_STATES }] : []),
        ...(kinds.includes('export') ? [{ kind: 'export' as const, states: exportStates(tenantId) }] : []),
    ]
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
                    .where((eb) =>
                        eb.or([
                            eb.and([
                                eb.or(
                                    due(tenantId).map(({ kind, states }) =>
                                        eb.and([eb('kind', '=', kind), eb('state', 'in', states)]),
                                    ),
                                ),
                                eb('next_run_at', 'is not', null),
                                eb('next_run_at', '<=', now),
                            ]),
                            // A copy kept for a person being erased (a backup restore brought the export back): its run
                            // expires it now, not at the erasure's own run.
                            ...(kinds.includes('export')
                                ? [
                                      eb.and([
                                          eb('kind', '=', 'export'),
                                          eb('state', '=', 'done'),
                                          eb(
                                              'subject_user_id',
                                              'in',
                                              eb
                                                  .selectFrom('personal_data_requests as erasure')
                                                  .select('erasure.subject_user_id')
                                                  .where('erasure.tenant_id', '=', tenantId)
                                                  .where('erasure.kind', '=', 'erase')
                                                  .where('erasure.state', 'in', ERASING_STATES),
                                          ),
                                      ]),
                                  ]
                                : []),
                        ]),
                    )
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
