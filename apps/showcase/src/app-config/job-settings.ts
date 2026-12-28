/**
 * What the app says about its job kinds, apart from the handlers that run them. `./jobs.ts` re-exports all of it, so
 * the framework reads it from the jobs seam.
 *
 * THIS MODULE LOADS NO HANDLER AND NO DATABASE MODULE: types, and modules of plain values (./actors is one). A static
 * demo that shows a kind imports its map from here, so whatever this loads is in the demo's bundle. And an empty list or
 * a `Map` declared in `./jobs.ts`, which loads every handler, fails the conformance suite's `org-id-sources` check once a
 * handler calls one of the kit's lookups. `teamSchedules`, `jobNotify` and `jobRetry` go here; this app declares no
 * `jobRetry`.
 */
import type { JobNotify } from '@sssb/kit/core/jobs'
import type { ScheduleSpec } from '@sssb/kit/core/schedules'
import { analyzerOrgSlug } from './actors'
import type { AppJobKind } from './jobs'

/**
 * The kinds a person may start (`POST /api/jobs`). The nightly sweep is not one: only a schedule starts it, and its audit
 * rows say so.
 */
export const startableJobKinds: readonly string[] = ['export-tickets', 'analyze-bundle'] satisfies AppJobKind[]

/** The recurring kinds every team runs, in a deployment too: the desk's nightly sweep of idle tickets, 09:00 UTC. */
export const teamSchedules: Partial<Record<AppJobKind, ScheduleSpec>> = {
    'close-idle-tickets': { type: 'daily', atUtcHour: 9, atUtcMinute: 0 },
}

/** The sweep tells the team what it closed, so its end notifies nobody unless it failed. */
export const jobNotify: Partial<Record<AppJobKind, JobNotify>> = {
    'close-idle-tickets': 'failure',
}

/**
 * Org slugs whose jobs are served by a dedicated service actor (the bundle-analyzer), so the
 * partner-desk's pending-build pool EXCLUDES them — keeping the two actors' pools disjoint. The
 * jobs adapter's listPendingBuilds filters against this list (simulated-mode-only world view).
 */
export const serviceManagedOrgSlugs: readonly string[] = [analyzerOrgSlug]
