/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE is a MUTATION the kit declares and a route only re-exports (safeinsights/sssb#472): the scan follows the
 * re-export into `@sssb/kit/server-lib/personal-data-handlers` and judges `askForOwnCopyPOST` there. It must open with
 * the cross-site guard (the kit's own `withPortErrors`, read through its relative import) and reach `authorize` with
 * the session's caller, as a route's own POST must. No exemption names this path.
 */
export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
