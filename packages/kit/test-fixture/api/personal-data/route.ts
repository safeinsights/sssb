/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../dockets/route.ts for what this tree is.
 *
 * THIS FILE is a READ the kit declares and a route only re-exports (safeinsights/sssb#472): the scan follows the
 * re-export into `@sssb/kit/server-lib/personal-data-handlers` and judges `ownDataGET` there, in the kit's own source,
 * where it imports `authorize` and `auth` relatively. It passes by reaching `authorize`, not by an exemption and not
 * by reading nothing (authorized-mutations.test.ts holds it to that).
 */
export { ownDataGET as GET } from '@sssb/kit/server-lib/personal-data-handlers'
