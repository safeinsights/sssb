import { processState } from '../core/process-state'

/**
 * How many simulated worlds this process has left behind: closed, reset or restored from a snapshot. The people
 * directory (./people-directory.ts) and the sign-in recorder (./sign-in-audit.ts) remember what they wrote, and those
 * rows went with the world, so each forgets when the count moves. A deployment has one database, and the count stays 0.
 */
const worlds = processState('world-epoch:v1', () => ({ count: 0 }))

export function worldEpoch(): number {
    return worlds.count
}

/** Makes every recorder in the process, in every copy of the kit, forget what it remembers writing. */
export function leaveWorld(): void {
    worlds.count += 1
}
