// @ts-check
import { portForRoot } from '../../packages/tools/src/ports.js'

/**
 * The port of pack and consume's contract databases, for both shapes, which run one after the other: the caller's
 * CONTRACT_PG_PORT, else one derived as `@sssb/tools/ports` derives a slot of an app's own, the default in a main
 * checkout and a port keyed on the checkout in a linked worktree. A derived port is below every ephemeral range, unlike
 * one asked of the OS (`listen(0)`), which an outbound connection can take before Postgres binds it
 * (safeinsights/sssb#1227).
 *
 * @param {string} checkout this repository's root
 * @param {Record<string, string | undefined>} [env]
 */
export function contractPgPort(checkout, env = process.env) {
    return env['CONTRACT_PG_PORT']
        ? portForRoot(checkout, 'contractPg', env)
        : portForRoot(checkout, { name: 'pack-contract', default: 30_100 }, {})
}
