// @ts-check
// Which directory a pack and consume run works in, and who holds it (safeinsights/sssb#1280). The run wipes that
// directory's workspaces, so one shared by two runs has the second delete the first's under its gates.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * A number that is this checkout's own, stable across runs.
 * @param {string} checkout this repository's root
 */
export const checkoutHash = (checkout) => createHash('sha1').update(checkout).digest().readUInt32BE(0)

/**
 * The directory a run works in when it is given no `--dir`: one per checkout, clones and linked worktrees alike.
 * @param {string} checkout this repository's root
 * @param {string} [tmp]
 */
export function defaultDirectory(checkout, tmp = tmpdir()) {
    return path.join(tmp, `sssb-pack-and-consume-${checkoutHash(checkout).toString(16).padStart(8, '0')}`)
}

const RUN_FILE = /^\.sssb-pack-and-consume\.run-(\d+)$/

/** @param {number} pid */
function isAlive(pid) {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        // EPERM: there is such a process, and it is another user's.
        return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM'
    }
}

/**
 * Takes `dir` for this process, or throws naming the live run that has it. Answers what gives it back.
 *
 * Each run writes a file of its own, named for its pid, and only then looks for another's: of two that start at the
 * same instant at least one sees the other, so they never both go on (both may stop). A file whose process is gone is
 * an earlier run's that was killed, and is removed.
 * @param {string} dir
 * @param {string} checkout who holds it, for the message the next run prints
 * @param {number} [pid]
 */
export function holdDirectory(dir, checkout, pid = process.pid) {
    const mine = path.join(dir, `.sssb-pack-and-consume.run-${pid}`)
    const release = () => rmSync(mine, { force: true })
    writeFileSync(mine, checkout)
    for (const name of readdirSync(dir)) {
        const other = Number(RUN_FILE.exec(name)?.[1] ?? 0)
        if (other === 0 || other === pid) continue
        const file = path.join(dir, name)
        if (!isAlive(other)) {
            rmSync(file, { force: true })
            continue
        }
        let holder = 'another checkout'
        try {
            holder = readFileSync(file, 'utf8')
        } catch {
            // It gave the directory back between the listing and here: still refused, and the next try has it.
        }
        release()
        // Another --dir is no way round a run of this same checkout: both would still pack from one source tree.
        const way = holder === checkout ? 'wait for that run' : 'wait for that run, or give this one its own with --dir'
        throw new Error(
            `${dir} is in use by another pack and consume run (pid ${other}, from ${holder}): it wipes its directory, so ` +
                `${way}. If pid ${other} is no such run, delete ${file}`,
        )
    }
    return release
}
