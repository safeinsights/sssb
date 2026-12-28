import type { JobHandler } from '@sssb/kit/ports/jobs'
import { digestEmailHandler } from '@sssb/kit/jobs/digest-email'
import { analyzeBundleHandler } from '@/jobs/analyze-bundle'
import { closeIdleTicketsHandler } from '@/jobs/close-idle-tickets'
import { exportTicketsHandler } from '@/jobs/export-tickets'

/**
 * The APP's job registrations (the seam side of packages/kit/src/core/jobs.ts, ADR-0012). Kinds compose like
 * migrations do: the framework owns statuses/machine/exportKeyPrefix + FRAMEWORK_JOB_KINDS; the app
 * registers its OWN kinds + handlers here. A real adopter replaces this file (its own kinds/handlers).
 *
 * THREE app kinds, on purpose — a registry with one member proves an extension point exists but never
 * that it composes:
 *   - `export-tickets` reads app rows and writes an artifact (the CSV the desk's SLA sweep mails around).
 *   - `analyze-bundle` reads an app row AND calls the llm port, then writes an artifact. Different
 *     ports, different shape, same handler contract — which is the thing worth proving.
 *   - `close-idle-tickets` is started by no person: every team's schedule runs it nightly (`teamSchedules`), it changes
 *     rows and tells the team's managers. The app guide's jobs topic prints its handler as the sweep to copy.
 *
 * COMPOSITION ROOT: `jobHandlers` is the single dispatch map the fake jobs adapter consumes. It merges
 * the framework handler (digest-email) with the app handlers. The framework fake adapter reaches BOTH
 * through this seam because the fence bans framework files from importing `@/jobs/*` directly; the seam
 * (app code) may import them.
 */
export const appJobKinds = ['export-tickets', 'analyze-bundle', 'close-idle-tickets'] as const
export type AppJobKind = (typeof appJobKinds)[number]

/** One handler per app job kind. Exhaustive over AppJobKind. */
export const appJobHandlers: Record<AppJobKind, JobHandler> = {
    'export-tickets': exportTicketsHandler,
    'analyze-bundle': analyzeBundleHandler,
    'close-idle-tickets': closeIdleTicketsHandler,
}

/** The composed dispatch map (framework kinds + app kinds) — the jobs adapter's single source. */
export const jobHandlers: Record<string, JobHandler> = {
    'digest-email': digestEmailHandler,
    ...appJobHandlers,
}

/**
 * The kinds' settings (schedules, notices, retries, service-managed orgs) are declared in ./job-settings.ts, which
 * loads no handler. Declare them there, not here.
 */
export * from './job-settings'
