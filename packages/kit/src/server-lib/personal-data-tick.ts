import type { DrainBudget } from '../db/drain-budget'
import { type PersonalDataDrainResult, runDuePersonalDataRequests } from '../db/personal-data-drain'
import type { DbPort } from '../ports/db'
import { type PersonalDataRunDeps, runPersonalDataRequest } from './personal-data'
import { type ErasureReplayResult, runErasureReplay } from './personal-data-replay'

/** What the scheduled tick's personal-data work did, and left, half by half. */
export interface PersonalDataTickResult {
    /** The erasure half of the drain. */
    erasures: PersonalDataDrainResult
    /** The replay after a backup restore; null where no erasure log is kept (storage `none`). */
    erasureReplay: ErasureReplayResult | null
    /** The export half of the drain. */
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
 * erasure cancels it (`erasure`) before anything is read: a restore never has a copy rebuilt, stored and offered for an
 * erased person. That holds only where the replay finished, so the export half makes a copy only in a tenant the replay
 * COVERED in this tick (`ErasureReplayRun.covered`: its log listed, every stale entry replayed, none left by the
 * bound or the deadline, none failed); everywhere else it still expires, cancels and cleans up, and a tenant whose log
 * fails every tick makes no copy until it is fixed (warned, by tenant id, each tick). With no erasure log, every
 * tenant counts as covered. A `done` export whose person the replay has just reopened an erasure for is expired in the
 * same half. Erasures come before the replay so that the replay's listing, which grows with every erasure ever made,
 * never takes their window.
 */
export async function runPersonalDataTick(
    db: DbPort,
    now: Date,
    deps: PersonalDataRunDeps,
    budgets: { erasures?: DrainBudget; replay?: DrainBudget; exports?: DrainBudget } = {},
): Promise<PersonalDataTickResult> {
    const run = async (tenantId: string, requestId: string) => {
        const outcome = await runPersonalDataRequest(db, tenantId, requestId, deps, now)
        return outcome.outcome === 'failed' ? ('failed' as const) : ('ran' as const)
    }
    const erasures = await runDuePersonalDataRequests(db, now, run, budgets.erasures, ['erase'])
    let erasureReplay: ErasureReplayResult | null = null
    // The tenants the export half may make a copy in; undefined: every tenant (no log is kept).
    let covered: ReadonlySet<string> | undefined
    if (deps.erasureLog) {
        const replayed = await runErasureReplay(
            db,
            now,
            { erasureLog: deps.erasureLog, auth: deps.auth, inventory: deps.inventory },
            budgets.replay,
        )
        const { covered: replayCovered, failedIn, ...counts } = replayed
        erasureReplay = counts
        covered = replayCovered
        for (const tenantId of failedIn) {
            console.warn(
                `SSSB personal data: no export is made in tenant ${tenantId} this tick: its erasure log could not be fully replayed`,
            )
        }
    }
    // Only now, with every erasure a restore undid reopened: the run cancels an export whose person has one open. An
    // export of a tenant the replay did not cover is not listed to be made; one whose row moved to `requested` since it
    // was listed (asked for again) meets a deadline already past, and its run does not start the build.
    const exportRun =
        covered === undefined
            ? run
            : async (tenantId: string, requestId: string) => {
                  if (covered.has(tenantId)) return run(tenantId, requestId)
                  const outcome = await runPersonalDataRequest(
                      db,
                      tenantId,
                      requestId,
                      { ...deps, exportDeadline: Number.NEGATIVE_INFINITY },
                      now,
                  )
                  return outcome.outcome === 'failed' ? ('failed' as const) : ('ran' as const)
              }
    const exports = await runDuePersonalDataRequests(db, now, exportRun, budgets.exports, ['export'], {
        buildExportsIn: covered,
    })
    return { erasures, erasureReplay, exports }
}
