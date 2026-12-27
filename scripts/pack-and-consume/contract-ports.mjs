// @ts-check
import { portForRoot } from '../../packages/tools/src/ports.js'

/**
 * Main-checkout ports of the two shapes' contract databases. Below every ephemeral range, unlike a port asked of the OS
 * (`listen(0)`), which an outbound connection can take before Postgres binds it (safeinsights/sssb#1227).
 */
const SLOTS = {
    multiApp: { name: 'pack-contract', default: 30_100 },
    generated: { name: 'pack-generated-contract', default: 30_101 },
}

/**
 * The port of each shape's embedded Postgres: the caller's CONTRACT_PG_PORT for both (the shapes run one after the
 * other), else one derived as `@sssb/tools/ports` derives a slot of an app's own: the default in a main checkout, a port
 * keyed on the checkout in a linked worktree, so two runs in two worktrees do not choose the same one.
 *
 * @param {string} checkout this repository's root
 * @param {Record<string, string | undefined>} [env]
 */
export function contractPorts(checkout, env = process.env) {
    if (env['CONTRACT_PG_PORT']) {
        const port = portForRoot(checkout, 'contractPg', env)
        return { multiApp: port, generated: port }
    }
    return {
        multiApp: portForRoot(checkout, SLOTS.multiApp, {}),
        generated: portForRoot(checkout, SLOTS.generated, {}),
    }
}
