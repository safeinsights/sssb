// @ts-check
// Which of the showcase's pages and route handlers its e2e suite reaches (safeinsights/sssb#1208).
//
//   pnpm e2e:reach                              runs the suite (`pnpm test:e2e:parallel`) recorded, then judges it
//   node scripts/e2e-reach.mjs check <dir>      judges the recordings in <dir>: CI's `e2e-reach`, over both shards'
//
// Fails on a page never served or a handler that never answered with a success, unless scripts/e2e-reach/named.mjs says
// why, and on a line there that no longer holds. Reached is not checked: what a spec asserts is its reviewer's to judge.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { judge, reachedBy, targetsOf } from './e2e-reach/engine.mjs'
import { NAMED } from './e2e-reach/named.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ROUTES = path.join(ROOT, 'apps/showcase/src/app')
const RECORDER = pathToFileURL(path.join(ROOT, 'scripts/e2e-reach/record.mjs')).href

/** @param {string} dir @returns {number} the exit code */
function check(dir) {
    const recordings = existsSync(dir)
        ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.log'))
        : []
    if (recordings.length === 0) {
        console.error(
            `no recording in ${dir}: the e2e servers ran without scripts/e2e-reach/record.mjs, or the recordings expired (CI keeps them 7 days: re-run all jobs)`,
        )
        return 1
    }
    const lines = recordings.flatMap((file) => readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean))
    const files = readdirSync(ROUTES, { recursive: true, encoding: 'utf8' })
        .map((file) => file.split(path.sep).join('/'))
        .filter((file) => /(^|\/)(page\.tsx?|route\.ts)$/.test(file))
        .sort()
    const targets = targetsOf(files.map((file) => ({ file, source: readFileSync(path.join(ROUTES, file), 'utf8') })))
    const reached = reachedBy(targets, lines)
    const { unreached, stale } = judge(targets, reached, NAMED)

    const summary = `The showcase's e2e reaches ${reached.size} of ${targets.length} pages and route handlers; ${Object.keys(NAMED).length} are named with a reason.`
    console.log(summary)
    if (process.env['GITHUB_STEP_SUMMARY']) appendFileSync(process.env['GITHUB_STEP_SUMMARY'], `${summary}\n`)
    for (const id of unreached) console.error(`  not reached: ${id}`)
    for (const id of stale) console.error(`  named, but reached or gone: ${id}`)
    if (unreached.length > 0) console.error('Write a spec that reaches it, or name it in scripts/e2e-reach/named.mjs.')
    if (stale.length > 0) console.error('Take its line out of scripts/e2e-reach/named.mjs.')
    return unreached.length + stale.length > 0 ? 1 : 0
}

const [command = 'run', dir] = process.argv.slice(2)
if (command === 'check' && dir) {
    process.exitCode = check(path.resolve(dir))
} else if (command === 'run' && !dir) {
    const scratch = mkdtempSync(path.join(tmpdir(), 'sssb-e2e-reach-'))
    try {
        const { status } = spawnSync('pnpm', ['test:e2e:parallel'], {
            cwd: ROOT,
            stdio: 'inherit',
            env: {
                ...process.env,
                E2E_REACH_DIR: scratch,
                NODE_OPTIONS: `${process.env['NODE_OPTIONS'] ?? ''} --import=${RECORDER}`.trim(),
            },
        })
        // A red suite reached less than it does, so there is nothing to judge.
        process.exitCode = status === 0 ? check(scratch) : 1
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
} else {
    console.error('usage: node scripts/e2e-reach.mjs [check <dir>]')
    process.exitCode = 2
}
