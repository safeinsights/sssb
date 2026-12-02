import { worldNow } from '../adapters/fake/clock'
import { publicOrigin } from '../adapters/edge-headers'
import { auth, db, erasureLog, isSimulated, jobs, personalDataExportMaxBytes, storageInUse } from '../adapters/index'
import {
    DEFAULT_DRAIN_MAX_ITEMS,
    DELIVERIES_WINDOW_MS,
    ERASURE_REPLAY_WINDOW_MS,
    PERSONAL_DATA_WINDOW_MS,
    RETRIES_WINDOW_MS,
    SCHEDULES_WINDOW_MS,
    SWEEP_WINDOW_MS,
    type DrainBudget,
    resolveDrainBudget,
} from '../db/drain-budget'
import { runDueRetries } from '../db/jobs'
import { runDuePersonalDataRequests } from '../db/personal-data-drain'
import { runDueSchedules } from '../db/schedules'
import { runDueDeliveries } from '../db/webhooks'
import { runPersonalDataRequest } from './personal-data'
import { type ErasureReplayResult, runErasureReplay } from './personal-data-replay'
import { dispatchWebhook } from './webhook-dispatch'

/**
 * The scheduled-work tick: drains every due `job_schedules` row (spawning its job) and every due outbound
 * webhook delivery, and says how many of each. It is the whole body of an app's `/api/webhooks/cron` route, so
 * that route is a three-line wrapper (`withWebhookSecret(async () => Response.json({ ok: true, ...(await
 * runScheduledTick()) }))`) and an app that takes SSSB as a package gets the same behaviour as a fork.
 *
 * Real world: an EventBridge rule POSTs that route on a fixed cadence with the shared secret in `x-sssb-webhook-secret`
 * (cutover row `scheduled-tick`; @sssb/cdk's `SssbApp` does it with `scheduledTick`). Nothing else ticks the scheduler: in `pnpm dev` an app with no Simulator has no
 * tick source until something POSTs the route (docs/adopting-reference.md, "The scheduled tick").
 *
 * "Now" is the trigger source's clock: real time in a real build; in a simulated world the Simulator's world clock
 * (real time plus the offset a demo advanced), so a tick honours a clock the demo moved. `worldNow()` is called
 * only behind `isSimulated`, so that offset is structurally unreachable in a real build.
 *
 * The same tick starts due job retries (safeinsights/sssb#135: a failed attempt of a kind that retries, once its delay
 * has run out) and drains due webhook deliveries: a scheduled digest that spawns a job whose status change enqueues a
 * delivery, and any delivery retry whose backoff has elapsed, both fire from one tick.
 *
 * The same tick runs due personal-data erasures (safeinsights/sssb#101): a held one whose hold is over, a failed or
 * blocked one whose backoff has run out, and a settling one's settle pass (`runPersonalDataRequest`,
 * ./personal-data.ts); and due exports: a copy of a person's data to make (or to try again after a backoff), one whose
 * 7 days are up to delete, a blocked one nobody asked for again in 7 days to cancel, and an ended one's cleanup run.
 *
 * Last, where an erasure log is kept (storage is not `none`), it replays the log after a backup restore
 * (`runErasureReplay`, ./personal-data-replay.ts): everyone the restore brought back gets an erasure due at once.
 *
 * A tick is BOUNDED (safeinsights/sssb#97): each drain starts at most a set number of rows and none after its window,
 * taking each tenant's due rows in turn so one tenant's backlog or slow endpoint cannot starve the rest
 * (../db/drain-budget.ts). What a tick leaves stays due and the next tick takes it; the result says how much was left
 * (`deferred`) and why (`stoppedBy`), for schedules, for job retries and for deliveries.
 */
export interface ScheduledTickResult {
    /** Jobs spawned from due schedules. */
    spawned: number
    /**
     * Due schedules whose spawn failed. One that failed inside the spawn transaction is backed off, or turned off when
     * its spec does not parse (safeinsights/sssb#215); one that failed after it committed (the audit write, the
     * runner's start) is not retried: its job is already queued and the schedule has moved to its next slot
     * (../db/schedules.ts, "Fault isolation").
     */
    failed: number
    /** Due schedules this tick listed and left for the next one (a lower bound: ../db/drain-budget.ts). */
    deferred: number
    /** What stopped the schedules drain early: `'items'` (its row bound), `'time'` (its window), or null. */
    stoppedBy: 'items' | 'time' | null
    /** What the job-retry drain did, and left (`runDueRetries`'s own result): retries started, and ones that failed to. */
    retries: Awaited<ReturnType<typeof runDueRetries>>
    /** What the delivery drain did, and left (`runDueDeliveries`'s own result). */
    deliveries: Awaited<ReturnType<typeof runDueDeliveries>>
    /** What the personal-data drain did, and left (`runDuePersonalDataRequests`'s own result). */
    personalData: Awaited<ReturnType<typeof runDuePersonalDataRequests>>
    /**
     * What the replay after a backup restore did, and left (`runErasureReplay`, ./personal-data-replay.ts); null where
     * no erasure log is kept (storage `none`).
     */
    erasureReplay: ErasureReplayResult | null
}

/**
 * How much one tick may start (../db/drain-budget.ts, safeinsights/sssb#97). The defaults suit SSSB's deployment, a
 * server with a 30-second limit: change them only for a server whose limit differs, or to drain less per tick.
 */
export interface TickBudget {
    /** The most lost jobs one tick's sweep fails (safeinsights/sssb#252); optional, so a full budget written before it still is one. */
    maxSweep?: number
    /** Milliseconds from the tick's start after which the sweep judges no more jobs; optional, as `maxSweep`. */
    sweepWindowMs?: number
    /** The most due schedules one tick spawns. */
    maxSchedules: number
    /** The most due job retries one tick starts. */
    maxRetries: number
    /** The most due webhook deliveries one tick attempts. */
    maxDeliveries: number
    /** Milliseconds from the tick's start after which no schedule is spawned. */
    schedulesWindowMs: number
    /** Milliseconds from the tick's start after which no job retry is started. */
    retriesWindowMs: number
    /** Milliseconds from the tick's start after which no delivery is attempted. */
    deliveriesWindowMs: number
    /** The most due personal-data requests one tick runs (safeinsights/sssb#101); optional, as `maxSweep`. */
    maxPersonalData?: number
    /** Milliseconds from the tick's start after which no personal-data request is run; optional, as `maxSweep`. */
    personalDataWindowMs?: number
    /** The most erasure-log entries one tick replays (safeinsights/sssb#101); optional, as `maxSweep`. */
    maxErasureReplay?: number
    /** Milliseconds from the tick's start after which no erasure-log entry is replayed; optional, as `maxSweep`. */
    erasureReplayWindowMs?: number
}

const DEFAULT_TICK_BUDGET: Required<TickBudget> = {
    maxSweep: DEFAULT_DRAIN_MAX_ITEMS,
    sweepWindowMs: SWEEP_WINDOW_MS,
    maxSchedules: DEFAULT_DRAIN_MAX_ITEMS,
    maxRetries: DEFAULT_DRAIN_MAX_ITEMS,
    maxDeliveries: DEFAULT_DRAIN_MAX_ITEMS,
    schedulesWindowMs: SCHEDULES_WINDOW_MS,
    retriesWindowMs: RETRIES_WINDOW_MS,
    deliveriesWindowMs: DELIVERIES_WINDOW_MS,
    maxPersonalData: DEFAULT_DRAIN_MAX_ITEMS,
    personalDataWindowMs: PERSONAL_DATA_WINDOW_MS,
    maxErasureReplay: DEFAULT_DRAIN_MAX_ITEMS,
    erasureReplayWindowMs: ERASURE_REPLAY_WINDOW_MS,
}

/**
 * Runs one tick: the jobs port's sweep, then the due schedules, then the due job retries, then the due deliveries, then
 * the due personal-data requests, each drain bounded by
 * `options.budget` (the defaults, for any value left out) and fair across tenants. `options.clock` is the wall clock
 * the windows are read against, `Date.now` unless a test passes its own; it never sets "now" for what is due. `options.random`
 * is the draws that shuffle the tenants and their rows, `Math.random` unless a test passes its own.
 */
export async function runScheduledTick(
    options: {
        budget?: { [K in keyof TickBudget]?: TickBudget[K] | undefined }
        clock?: () => number
        random?: () => number
    } = {},
): Promise<ScheduledTickResult> {
    const clock = options.clock ?? Date.now
    const startedAt = clock()
    // Field by field, so a field given as `undefined` (an unset environment value, say) means the default, never a hole.
    const given = options.budget ?? {}
    const budget: Required<TickBudget> = {
        maxSweep: given.maxSweep ?? DEFAULT_TICK_BUDGET.maxSweep,
        sweepWindowMs: given.sweepWindowMs ?? DEFAULT_TICK_BUDGET.sweepWindowMs,
        maxSchedules: given.maxSchedules ?? DEFAULT_TICK_BUDGET.maxSchedules,
        maxRetries: given.maxRetries ?? DEFAULT_TICK_BUDGET.maxRetries,
        maxDeliveries: given.maxDeliveries ?? DEFAULT_TICK_BUDGET.maxDeliveries,
        schedulesWindowMs: given.schedulesWindowMs ?? DEFAULT_TICK_BUDGET.schedulesWindowMs,
        retriesWindowMs: given.retriesWindowMs ?? DEFAULT_TICK_BUDGET.retriesWindowMs,
        deliveriesWindowMs: given.deliveriesWindowMs ?? DEFAULT_TICK_BUDGET.deliveriesWindowMs,
        maxPersonalData: given.maxPersonalData ?? DEFAULT_TICK_BUDGET.maxPersonalData,
        personalDataWindowMs: given.personalDataWindowMs ?? DEFAULT_TICK_BUDGET.personalDataWindowMs,
        maxErasureReplay: given.maxErasureReplay ?? DEFAULT_TICK_BUDGET.maxErasureReplay,
        erasureReplayWindowMs: given.erasureReplayWindowMs ?? DEFAULT_TICK_BUDGET.erasureReplayWindowMs,
    }
    const now = isSimulated ? worldNow() : new Date()
    // A runner that can lose a job (JOBS_RUNNER=in-process mid-run, or codebuild, whose build can end unreported) fails
    // the lost ones first, inside a window of its own; its count is not reported here, the failed jobs' errors say it.
    // Checked as the drains' budgets are, and before the sweep's try, so a malformed one (NaN, 0) throws rather than
    // unbounding the sweep or stopping it for good.
    const sweepBudget = resolveDrainBudget({
        maxItems: budget.maxSweep,
        deadline: startedAt + budget.sweepWindowMs,
        clock,
        ...(options.random && { random: options.random }),
    })
    try {
        await jobs.sweep?.(now, sweepBudget)
    } catch (error) {
        // A sweep that fails must not stop the schedules and deliveries behind it.
        console.warn(
            `SSSB tick: the jobs port's sweep failed: ${error instanceof Error ? error.message : String(error)}`,
        )
    }
    // Every window runs from the tick's start, so the sweep and the drains before count against a later drain's window
    // too, and each keeps the part of its window the ones before it leave.
    const { spawned, failed, deferred, stoppedBy } = await runDueSchedules(db, jobs, now, {
        maxItems: budget.maxSchedules,
        deadline: startedAt + budget.schedulesWindowMs,
        clock,
        ...(options.random && { random: options.random }),
    })
    const retries = await runDueRetries(
        db,
        jobs,
        now,
        {
            maxItems: budget.maxRetries,
            deadline: startedAt + budget.retriesWindowMs,
            clock,
            ...(options.random && { random: options.random }),
        },
        notifyRetryEnd,
    )
    const deliveries = await runDueDeliveries(db, now, dispatchWebhook, {
        maxItems: budget.maxDeliveries,
        deadline: startedAt + budget.deliveriesWindowMs,
        clock,
        ...(options.random && { random: options.random }),
    })
    // An erasure waits days in its hold, and an export one tick leaves a later tick runs, so the drain takes what the
    // deliveries leave of its window (../db/drain-budget.ts). Then the replay after a backup restore, in what the drains
    // leave of its own window: a request it reopens is due at once, for the next tick's drain. After the drain, so its
    // listing (which grows with the log) never takes the erasures' window.
    const { personalData, erasureReplay } = await runPersonalDataWork(now, {
        personalData: {
            maxItems: budget.maxPersonalData,
            deadline: startedAt + budget.personalDataWindowMs,
            clock,
            ...(options.random && { random: options.random }),
        },
        replay: {
            maxItems: budget.maxErasureReplay,
            deadline: startedAt + budget.erasureReplayWindowMs,
            clock,
            ...(options.random && { random: options.random }),
        },
    })
    return { spawned, failed, deferred, stoppedBy, retries, deliveries, personalData, erasureReplay }
}

/**
 * The personal-data half of a tick (safeinsights/sssb#101): the due erasures and exports run, then the erasure log's
 * replay after a backup restore. The scheduled tick calls it with its windows; the Simulator's clock and run-due
 * controls call it with none, as they run no server limit (`../server-lib/simulator-api.ts`).
 */
export async function runPersonalDataWork(
    now: Date,
    budgets: { personalData?: DrainBudget; replay?: DrainBudget } = {},
): Promise<{
    personalData: Awaited<ReturnType<typeof runDuePersonalDataRequests>>
    erasureReplay: ErasureReplayResult | null
}> {
    const personalData = await runDuePersonalDataRequests(
        db,
        now,
        async (tenantId, requestId) => {
            const run = await runPersonalDataRequest(
                db,
                tenantId,
                requestId,
                // The fan-out's dependencies are built only when a notice is to go out. An export's size bound and the
                // origin its email links on are the server's (`PUBLIC_ORIGIN`: the tick has no request to read one from).
                {
                    auth,
                    storage: storageInUse,
                    erasureLog,
                    notify: async () => (await import('./notify-deps')).makeNotifyDeps(),
                    exportMaxBytes: personalDataExportMaxBytes,
                    publicOrigin: () => publicOrigin(),
                },
                now,
            )
            return run.outcome === 'failed' ? 'failed' : 'ran'
        },
        budgets.personalData,
    )
    const erasureReplay = erasureLog ? await runErasureReplay(db, now, { erasureLog, auth }, budgets.replay) : null
    return { personalData, erasureReplay }
}

/**
 * A retry whose start threw has been recorded failed; when it was the last attempt, that is the job's end, so it notifies
 * as every runner's failure does (`notifyJobTerminal` skips one that armed a further attempt). The Simulator's clock and
 * run-due controls pass it to `runDueRetries` too. Loaded when it is needed:
 * the notifier reaches the adapter registry's auth port, which a tick that starts every retry never touches.
 */
export async function notifyRetryEnd(input: { tenantId: string; jobId: string }): Promise<void> {
    const [{ notifyJobTerminal }, { makeNotifyDeps }, { auth }] = await Promise.all([
        import('./notify'),
        import('./notify-deps'),
        import('../adapters/index'),
    ])
    await notifyJobTerminal(await makeNotifyDeps(), auth, { ...input, status: 'failed' })
}
