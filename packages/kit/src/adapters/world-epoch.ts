import { processState } from '../core/process-state'

/**
 * Moves whenever the simulated database is closed (a snapshot's save included) or its directories are replaced (a reset,
 * a restore), more than once for some: only whether it moved means anything. The people directory
 * (./people-directory.ts) and the sign-in recorder (./sign-in-audit.ts) remember what they wrote, and those rows may
 * have gone with the world, so each forgets when it moves, and writes nothing for a session resolved before it moved.
 * The auth port's refused bindings (./configured-auth.ts), refused personal tokens (../server-lib/failed-sign-ins.ts)
 * and the tokens a member list still names (../server-lib/personal-tokens.ts) key what they remember on it: a restored
 * snapshot brings the same ids back. A deployment has no simulated world, so there it stays 0.
 */
const worlds = processState('world-epoch:v1', () => ({ count: 0 }))

export function worldEpoch(): number {
    return worlds.count
}

/** Makes every recorder in the process, in every copy of the kit, forget what it remembers writing. */
export function leaveWorld(): void {
    worlds.count += 1
}
