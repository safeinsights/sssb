/**
 * The seam re-export of the fixture's seed world (ADR-0012). Framework code that needs the world — the
 * fake auth adapter, the DB seeder, per-tenant theming, the static-demo twin — imports it THROUGH here,
 * so WHERE the seed lives is the app's business. The fixture keeps its one directory up, beside the
 * seam rather than inside it.
 *
 * `appSeedRows` is the seam's optional half, the fixture's few product rows (./db/seed-rows.ts), which the framework's
 * seeder runs once its own tables are in place.
 */
export * from '../seed'
/** @public: the framework's seeder looks it up by name on this module's namespace, which knip cannot follow. */
export { appSeedRows } from './db/seed-rows'
