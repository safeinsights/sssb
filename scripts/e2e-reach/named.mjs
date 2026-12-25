// @ts-check
/**
 * The showcase's pages and handlers no e2e spec reaches, each with why and what covers it instead
 * (scripts/e2e-reach.mjs). Every other one must be reached, and one named here that is reached after all fails too.
 * A person can do it on a screen? Then it gets a spec, not a line here.
 *
 * @type {Record<string, string>}
 */
export const NAMED = {
    'GET api/simulator/ticker/route.ts':
        'served only by a simulated `next dev`, and CI runs a build; its route.test.ts',
    'POST api/simulator/ticker/route.ts':
        'served only by a simulated `next dev`, and CI runs a build; its route.test.ts',
    'POST api/webhooks/cron/route.ts':
        "the scheduler's call, by a shared secret; its route.test.ts, and the Simulator runs the same tick",
    'POST api/webhooks/email/route.ts':
        "the mail provider's call, by a signature; its route.test.ts, and the Simulator runs the same intake",
    'PUT api/storage-upload/route.ts':
        'the upload form of a store without presigned POST, which the showcase does not use; its route.test.ts',
}
