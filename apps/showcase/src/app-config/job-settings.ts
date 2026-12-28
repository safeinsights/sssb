/**
 * What the app says about its job kinds, apart from the handlers that run them. `./jobs.ts` re-exports all of it, so
 * the framework reads it from the jobs seam.
 *
 * THIS MODULE LOADS NO HANDLER AND NO DATABASE MODULE: types, and modules of plain values (./actors is one). A static
 * demo that shows a kind imports its map from here, so whatever this loads is in the demo's bundle. And an empty list or
 * a `Map` declared in `./jobs.ts`, which loads every handler, fails the conformance suite's `org-id-sources` check once a
 * handler calls one of the kit's lookups. `teamSchedules`, `jobNotify` and `jobRetry` go here; this app declares none of
 * them.
 */
import { analyzerOrgSlug } from './actors'

/**
 * Org slugs whose jobs are served by a dedicated service actor (the bundle-analyzer), so the
 * partner-desk's pending-build pool EXCLUDES them — keeping the two actors' pools disjoint. The
 * jobs adapter's listPendingBuilds filters against this list (simulated-mode-only world view).
 */
export const serviceManagedOrgSlugs: readonly string[] = [analyzerOrgSlug]
