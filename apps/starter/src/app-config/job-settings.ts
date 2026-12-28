/**
 * What the app says about its job kinds, apart from the handlers that run them. `./jobs.ts` re-exports all of it, so
 * the framework reads it from the jobs seam.
 *
 * THIS MODULE LOADS NO HANDLER AND NO DATABASE MODULE: import types (`import type`) and, at most, modules of plain
 * values. A static demo that shows a kind imports its map from here, so whatever this loads is in the demo's bundle. And
 * an empty list or a `Map` declared in `./jobs.ts`, which loads every handler, fails the conformance suite's
 * `org-id-sources` check once a handler calls one of the kit's lookups.
 *
 * Declare here, when a kind needs one (the guide's jobs rules give each one's shape):
 *   - `teamSchedules`: the recurring kinds every team runs, and when;
 *   - `jobNotify`: which of a kind's ends notify the team's admins and staff;
 *   - `jobRetry`: which failed kinds are tried again.
 * A kind's name is typed by `import type { AppJobKind } from './jobs'`.
 */

/**
 * Org slugs whose jobs are served by a dedicated service actor, excluded from the generic pending-build
 * pool. EMPTY: this app registers no actors, so no org is service-managed.
 */
export const serviceManagedOrgSlugs: readonly string[] = []
