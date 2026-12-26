/**
 * The line a fixture's script runs to say who it is. The pid is written beside the file and renamed into place, so the
 * file never exists without it: `writeFileSync` creates a file before it writes to it, and a test that waits with
 * `existsSync` and reads in that gap gets `''`. `Number('')` is 0, and `process.kill(0, 0)` asks after the test's own
 * process group, which is always there, so the wait for the process to die times out (safeinsights/sssb#1204).
 *
 * `pid` is the JavaScript expression the script writes, `process.pid` unless it names a child of its own.
 */
export function writesPid(pidFile: string, pid = 'process.pid') {
    const partial = JSON.stringify(`${pidFile}.partial`)
    const whole = JSON.stringify(pidFile)
    return `require('node:fs').writeFileSync(${partial}, String(${pid})); require('node:fs').renameSync(${partial}, ${whole})`
}
