// @ts-check
// `pnpm drill [id ...]`: takes each safeguard of scripts/drills/list.mjs out in turn and checks that the test it names
// fails (safeinsights/sssb#1205). Coverage says a line ran; this says somebody would notice it gone.
//
// First every test file the drills use runs as it is: a test that is red anyway proves nothing. Then each drill is a
// Vitest run of its own (vitest.drill.config.ts), a few at a time, each contract one on a Postgres of its own.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { takeOut, verdict } from './drills/engine.mjs'
import { DRILLS } from './drills/list.mjs'

/** @import { Drill } from './drills/list.mjs' */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const AT_ONCE = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))
/** A drill takes seconds; one this long hangs, which is no test noticing. */
const LIMIT_MS = 180_000

/** @returns {Promise<number>} */
const freePort = () =>
    new Promise((resolve, reject) => {
        const probe = createServer()
        probe.on('error', reject)
        probe.listen(0, '127.0.0.1', () => {
            const address = probe.address()
            probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
        })
    })

/**
 * One Vitest run, its output kept.
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<{ code: number | null, output: string }>}
 */
async function vitest(args, env = {}) {
    const port = await freePort()
    return new Promise((resolve, reject) => {
        const child = spawn('pnpm', ['exec', 'vitest', 'run', ...args], {
            cwd: ROOT,
            // CONTRACT_DATABASE_URL would put every contract drill on one server, over databases of the same names.
            env: { ...process.env, CONTRACT_DATABASE_URL: '', CONTRACT_PG_PORT: String(port), ...env },
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: LIMIT_MS,
        })
        let output = ''
        child.stdout.on('data', (chunk) => (output += chunk))
        child.stderr.on('data', (chunk) => (output += chunk))
        child.on('error', reject)
        child.on('close', (code) => resolve({ code, output }))
    })
}

const CONFIG = { unit: 'vitest.config.ts', contract: 'vitest.contract.config.ts' }

/**
 * The drills' test files as they are. Answers false, having said why, when one is red.
 * @param {Drill[]} drills
 */
async function unbroken(drills) {
    const runs = Object.entries(Object.groupBy(drills, (drill) => drill.suite)).map(async ([suite, group]) => {
        const projects = [...new Set(group.map((drill) => drill.project))].flatMap((name) => ['--project', name])
        const files = [...new Set(group.map((drill) => drill.test))]
        const { code, output } = await vitest([
            '--config',
            CONFIG[/** @type {'unit' | 'contract'} */ (suite)],
            ...projects,
            ...files,
        ])
        if (code !== 0) console.error(`${output}\nThe ${suite} tests the drills use fail with nothing taken out.`)
        return code === 0
    })
    return (await Promise.all(runs)).every(Boolean)
}

/**
 * @param {Drill} drill
 * @param {string} scratch
 */
async function run(drill, scratch) {
    const reportFile = path.join(scratch, `${drill.id}.json`)
    const loadedFile = path.join(scratch, `${drill.id}.loaded`)
    const args = ['--config', 'vitest.drill.config.ts', '--project', drill.project, drill.test]
    const { output } = await vitest([...args, '--reporter=json', `--outputFile=${reportFile}`], {
        DRILL_ID: drill.id,
        DRILL_LOADED_FILE: loadedFile,
    })
    const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : null
    return { ...verdict(drill, { report, loaded: existsSync(loadedFile) }), output }
}

const wanted = process.argv.slice(2)
const unknown = wanted.filter((id) => !DRILLS.some((drill) => drill.id === id))
if (unknown.length > 0) {
    console.error(`no such drill: ${unknown.join(', ')}. The drills: ${DRILLS.map((drill) => drill.id).join(', ')}`)
    process.exit(2)
}
const drills = wanted.length > 0 ? DRILLS.filter((drill) => wanted.includes(drill.id)) : DRILLS
for (const drill of drills) takeOut(drill, readFileSync(path.join(ROOT, drill.file), 'utf8'))

const started = Date.now()
if (!(await unbroken(drills))) process.exit(1)

const scratch = mkdtempSync(path.join(tmpdir(), 'sssb-drill-'))
/** @type {string[]} */
const missed = []
try {
    const queue = [...drills]
    await Promise.all(
        Array.from({ length: AT_ONCE }, async () => {
            for (let drill = queue.shift(); drill; drill = queue.shift()) {
                const { caught, why, output } = await run(drill, scratch)
                console.log(`${caught ? 'noticed ' : 'MISSED  '} ${drill.id}${caught ? '' : `: ${why}`}`)
                if (caught) continue
                missed.push(drill.id)
                if (process.env['DRILL_VERBOSE']) console.log(output)
            }
        }),
    )
} finally {
    rmSync(scratch, { recursive: true, force: true })
}
console.log(
    `${drills.length - missed.length} of ${drills.length} noticed, in ${Math.round((Date.now() - started) / 1000)} s`,
)
if (missed.length > 0) {
    console.error(`Taken out, and the test that should fail did not: ${missed.join(', ')} (scripts/drills/list.mjs)`)
    process.exit(1)
}
