// @ts-check
import { portForRoot } from '../../packages/tools/src/ports.js'
import { checkoutHash } from './directory.mjs'

/**
 * The port of pack and consume's contract databases, for both shapes, which run one after the other: the caller's
 * CONTRACT_PG_PORT, else one keyed on the checkout, in a main checkout too, since two clones may run at once
 * (safeinsights/sssb#1280). From 20000 to 29999, below every ephemeral range, unlike a port asked of the OS
 * (`listen(0)`), which an outbound connection can take before Postgres binds it (safeinsights/sssb#1227).
 *
 * @param {string} checkout this repository's root
 * @param {Record<string, string | undefined>} [env]
 */
export function contractPgPort(checkout, env = process.env) {
    return env['CONTRACT_PG_PORT']
        ? portForRoot(checkout, 'contractPg', env)
        : 20_000 + (checkoutHash(checkout) % 10_000)
}
