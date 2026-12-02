import type { DrainBudget } from '../db/drain-budget'
import { type PersonalDataDrainResult, runDuePersonalDataRequests } from '../db/personal-data-drain'
import type { DbPort } from '../ports/db'
import { type ErasureLogVerdicts, type PersonalDataRunDeps, runPersonalDataRequest } from './personal-data'
import { type ErasureReplayResult, runErasureReplay } from './personal-data-replay'

/** What the scheduled tick's personal-data work did, and left, half by half. */
export interface PersonalDataTickResult {
    /** The erasure half of the drain. */
    erasures: PersonalDataDrainResult
    /** The replay after a backup restore; null where no erasure log is kept (storage `none`). */
    erasureReplay: ErasureReplayResult | null
    /** The export half of the drain; an export waiting for its tenant's log to be replayed counts as `deferred`. */
    exports: PersonalDataDrainResult
}

/**
 * The scheduled tick's personal-data work (safeinsights/sssb#101, #388), in its fixed order, each part in its own
 * budget (`runScheduledTick` passes the windows of ../db/drain-budget.ts; a part given none is unbounded):
 *
 * 1. the due ERASURES (`runDuePersonalDataRequests`, kind `erase`): a hold that is over, a backoff that ran out, a
 *    settle pass;
 * 2. the REPLAY after a backup restore (`runErasureReplay`, ./personal-data-replay.ts), where an erasure log is kept:
 *    everyone a restore brought back gets an erasure, `running` and due at once (run by the next tick's erasure half);
 * 3. the due EXPORTS (kind `export`): a copy to make, one to expire, a blocked one to cancel, an ended one's cleanup.
 *
 * Exports come after the replay so that an export a restore brought back in `requested` or `running`, for a person
 * erased after the backup, meets the erase request the replay has just reopened, and the run's own check for an open
 * erasure cancels it (`erasure`) before anything is read. The tick's replay is not what guards it, though: it may be
 * cut by its bound or its window, and an export is run outside the tick too. Where a log is kept, every run that would
 * make a copy first replays its own tenant's log (`runPersonalDataRequest`), and makes the copy only once that comes
 * back clean, so a restore never has a copy rebuilt, stored and offered for an erased person. A `done` export whose
 * person the replay has just reopened an erasure for is expired in the same half. Erasures come before the replay so
 * that the replay's listing, which grows with every erasure ever made, never takes their window.
 *
 * ONE VERDICT PER TENANT PER TICK. The tick keeps each tenant's verdict on its log (`ErasureLogVerdicts`, the runs'
 * `replayVerdicts`): the replay records the tenants it found clean or failing, and the first export run in a tenant it
 * did not finish records its own. A clean tenant's log is not listed again in the tick; in one that is not clean, the
 * tick's other exports are not claimed (their rows say `export.replay`), one warning says so, and each counts as
 * `deferred`, as does an export whose run released it.
 */
export async function runPersonalDataTick(
    db: DbPort,
    now: Date,
    deps: PersonalDataRunDeps,
    budgets: { erasures?: DrainBudget; replay?: DrainBudget; exports?: DrainBudget } = {},
): Promise<PersonalDataTickResult> {
    const verdicts: ErasureLogVerdicts = new Map()
    // `deps` with the tick's verdicts, and not a spread of it: the scheduled tick reads the registry's ports through
    // getters, only when a run first needs them, and a spread would read them all now.
    const runDeps = Object.create(deps, {
        replayVerdicts: { value: verdicts, enumerable: true },
    }) as PersonalDataRunDeps
    const run = async (tenantId: string, requestId: string) => {
        const outcome = await runPersonalDataRequest(db, tenantId, requestId, runDeps, now)
        if (outcome.outcome === 'failed') return 'failed' as const
        return outcome.outcome === 'skipped' && outcome.reason === 'export.replay'
            ? ('deferred' as const)
            : ('ran' as const)
    }
    const erasures = await runDuePersonalDataRequests(db, now, run, budgets.erasures, ['erase'])
    let erasureReplay: ErasureReplayResult | null = null
    if (deps.erasureLog) {
        erasureReplay = await runErasureReplay(
            db,
            now,
            { erasureLog: deps.erasureLog, auth: deps.auth, inventory: deps.inventory },
            budgets.replay,
            verdicts,
        )
    }
    // Only now, with every erasure a restore undid that the replay reached reopened: the run cancels an export whose
    // person has one open, and replays its own tenant's log first for the rest.
    const exports = await runDuePersonalDataRequests(db, now, run, budgets.exports, ['export'])
    return { erasures, erasureReplay, exports }
}
