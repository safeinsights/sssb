// @ts-check
/** What a drill does to a source file and what it asks of the run, with nothing that touches a disk or a process. */

/** @import { Drill } from './list.mjs' */

/**
 * `source` with the drill's safeguard taken out.
 * @param {Drill} drill
 * @param {string} source
 */
export function takeOut(drill, source) {
    const found = source.split(drill.take).length - 1
    if (found !== 1) {
        throw new Error(
            `${drill.id}: its text stands ${found} times in ${drill.file}, not once. If the safeguard moved or was reworded, update scripts/drills/list.mjs; if it is gone, that is what the drill is for.`,
        )
    }
    return source.replace(drill.take, () => drill.leave)
}

/**
 * The part of Vitest's JSON report a verdict reads.
 * @typedef {{ testResults: { assertionResults: { fullName: string, status: string }[] }[] }} Report
 */

/**
 * Whether the run noticed: the test the drill names must be among those that failed. A run that failed any other way (a
 * file that does not parse, a test that broke for a reason of its own) noticed nothing.
 * @param {Drill} drill
 * @param {{ report: Report | null, loaded: boolean }} run
 * @returns {{ caught: boolean, why: string }}
 */
export function verdict(drill, { report, loaded }) {
    if (!loaded) return { caught: false, why: `${drill.test} never loaded ${drill.file}, so nothing was taken out` }
    if (!report) return { caught: false, why: 'the run left no report' }
    const tests = report.testResults.flatMap((file) => file.assertionResults)
    const failed = tests.filter((test) => test.status === 'failed').map((test) => test.fullName)
    if (failed.some((name) => name.includes(drill.fails))) return { caught: true, why: '' }
    if (failed.length > 0) return { caught: false, why: `other tests failed, not the one named: ${failed.join(' | ')}` }
    return { caught: false, why: tests.length === 0 ? 'no test ran' : `all ${tests.length} tests passed without it` }
}
