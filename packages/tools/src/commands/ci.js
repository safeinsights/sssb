// @ts-check
// `sssb ci <job>`: the logic of a CI job, so a workflow step is one command that comes from the app's lockfile and
// cannot drift from the installed packages (ADR-0014 part 7). The reusable workflow
// (.github/workflows/app-checks.yml, P10) runs every job here, and SSSB's own checks.yml runs it.
//
//   sssb ci lint-typecheck-unit [--apps <dirs>]  the workspace's lint, typecheck and unit tests, then
//                                                `sssb check-fences` in each app and over the workspace's own
//                                                packages (`--packages`), `sssb doctor` once and
//                                                `sssb check-e2e` in each app
//       [--only lint-typecheck | --only unit]    all of that but the unit tests, or the unit tests alone: one job's
//                                                half each, when the two run side by side
//       [--shard <i>/<n>]                        with `--only unit`: the i-th of n Vitest shards, which also writes
//                                                Vitest's blob report (.vitest-reports/blob-<i>-<n>.json)
//       [--no-coverage]                          the unit run (`test:unit`) even where the workspace defines the
//                                                coverage run (`test:coverage`), which it otherwise runs instead
//   sssb ci merge-unit --shards <n>              merge the n shards' blob reports into one report (and one coverage
//       [--no-coverage]                          report, unless the shards ran without coverage), failing unless
//                                                exactly those n reports are there
//   sssb ci contract                             the workspace's real-Postgres contract tests
//   sssb ci matrix [--apps <dirs>]               print the e2e shards and the static-demo apps (and write both to
//       [--e2e-shards <n>]                       $GITHUB_OUTPUT as `e2e=` and `demo-static=`). With n over 1, each app's
//                                                e2e (its `destructive` project aside) is n Playwright shards, or the
//                                                number its package.json's `sssb.e2eShards` says
//   sssb ci e2e-shards [--apps <dirs>]           print the e2e shard matrix alone (and write `matrix=`)
//       [--e2e-shards <n>]
//   sssb ci e2e [--app <dir>] [--project <p>]    run one shard (the app in the working directory by default);
//       [--shard <i>/<n>]                        `--project '!<p>'` runs every project a bare run would but <p>;
//                                                a teardown whose owner it runs is not named, and runs after it.
//                                                `--shard`, with n over 1, runs Playwright itself (not `test:e2e`) on the
//                                                i-th of n shards, and fails a shard that has no test to run or that
//                                                would run a `destructive` project
//   sssb ci demo-static [--app <dir>]            build an app's static demo (each app's, with no --app), check its
//                                                size, run its e2e
//   sssb ci synth --filter <selector>            run `synth` in the infra package(s) a pnpm filter selects
//
// `--apps` is a whitespace-separated list of app directories relative to the workspace root; without it, the
// workspace's apps (the root package.json's `sssb.apps`, or every `apps/<name>` package). A job that finds nothing to
// run FAILS rather than passing empty: a check that ran nothing is not a green check.
//
// `e2e-shards` and `matrix` import nothing outside Node, so they can run before `pnpm install`, from the package's
// source; app-checks.yml's `discover` installs first because it runs `pnpm exec`.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
    appLabels,
    normalAppDir,
    readJson,
    takeAppDir,
    takeFlag,
    takeOption,
    UsageError,
    workspaceApps,
    workspaceRootOf,
} from '../app.js'
import { shellSegments } from './doctor-checks.js'

const PLAYWRIGHT_CONFIGS = [
    'playwright.config.ts',
    'playwright.config.mts',
    'playwright.config.cts',
    'playwright.config.js',
    'playwright.config.mjs',
    'playwright.config.cjs',
]

/**
 * @param {string} cwd
 * @param {string[]} command
 */
function sh(cwd, command) {
    console.log(`\n$ (${cwd}) ${command.join(' ')}`)
    const result = spawnSync(command[0] ?? '', command.slice(1), { cwd, stdio: 'inherit' })
    if (result.error) throw result.error
    return result.status ?? 1
}

/**
 * The apps a job covers, relative to the workspace root: `--apps`'s list when given, each of which must be a package,
 * or the workspace's apps. A listed app is normalised (`./apps/a/` is `apps/a`) and named once. An app the list leaves
 * out (`--apps`, or the root's `sssb.apps` when there is no `--apps`), among the workspace's apps and every
 * `apps/<name>` package, is named in a warning (a GitHub Actions annotation on CI): the caller chose the list, and a
 * list that went stale when an app was added is the way an app goes unchecked with every check green.
 * @param {string} root
 * @param {string | undefined} listed
 * @param {{ warn?: boolean }} [options] `warn: false` for a job that covers the same apps as one that warns
 * @returns {string[]}
 */
export function appsOf(root, listed, { warn = true } = {}) {
    if (listed === undefined || listed.trim() === '') {
        const apps = workspaceApps(root)
        if (warn) warnLeftOut(root, apps, '`sssb.apps` in the root package.json')
        return apps
    }
    /** @type {string[]} */
    const apps = []
    for (const app of listed.split(/\s+/).filter(Boolean)) {
        if (path.isAbsolute(app) || app.split(/[\\/]/).includes('..')) {
            throw new UsageError(`sssb ci: --apps names ${app}: each app is a directory inside the workspace`)
        }
        if (!existsSync(path.join(root, app, 'package.json'))) {
            throw new UsageError(`sssb ci: --apps names ${app}, which is not a package (no package.json)`)
        }
        const normal = normalAppDir(app)
        if (!apps.includes(normal)) apps.push(normal)
    }
    if (warn) warnLeftOut(root, apps, '--apps')
    return apps
}

/**
 * Names, in a warning (a GitHub Actions annotation on CI), every app the job does not cover: one the workspace lists
 * as an app, or an `apps/<name>` package. The caller chose the list, so this is not a failure, but a list that went
 * stale when an app was added is the way an app goes unchecked with every check green.
 * @param {string} root
 * @param {string[]} apps
 * @param {string} source
 */
function warnLeftOut(root, apps, source) {
    const appsDir = path.join(root, 'apps')
    const underApps = existsSync(appsDir)
        ? readdirSync(appsDir, { withFileTypes: true })
              .filter((entry) => entry.isDirectory() && existsSync(path.join(appsDir, entry.name, 'package.json')))
              .map((entry) => `apps/${entry.name}`)
        : []
    const left = [...new Set([...workspaceApps(root), ...underApps])].filter((app) => !apps.includes(app)).sort()
    if (left.length === 0) return
    const note = `${source} leaves out ${left.join(', ')}: their e2e, static demo and check-fences do not run`
    console.log(process.env['GITHUB_ACTIONS'] ? `::warning title=sssb ci::${note}` : `WARNING: ${note}`)
}

/** The most shards an app's browser tests split into, as app-checks.yml's `e2e-shards` input allows. */
export const MAX_E2E_SHARDS = 8

/**
 * The number of shards an app's ordinary projects split into: its package.json's `sssb.e2eShards`, else `fallback` (the
 * caller's `--e2e-shards`). An app's own number wins, since a workspace may hold one large suite and several small ones.
 * @param {string} root
 * @param {string} app
 * @param {number} fallback
 * @returns {number}
 */
function e2eShardCount(root, app, fallback) {
    const declared = readJson(path.join(root, app, 'package.json')).sssb?.e2eShards
    if (declared === undefined) return fallback
    if (!Number.isInteger(declared) || declared < 1 || declared > MAX_E2E_SHARDS) {
        throw new UsageError(
            `sssb ci: ${app}/package.json's \`sssb.e2eShards\` must be a whole number from 1 to ${MAX_E2E_SHARDS}, not ${JSON.stringify(declared)}`,
        )
    }
    return declared
}

/**
 * One shard per app running its own `test:e2e` script, UNLESS the app's Playwright config declares a project
 * literally named `destructive`, in which case it splits in two: every OTHER project a bare `playwright test` runs
 * (`--project '!destructive'`, resolved when the shard runs, since only Playwright can read the config's project list;
 * safeinsights/sssb#445), and the destructive one with `--workers=1 --no-deps`, whose specs still share one world with
 * each other. Parallelism is only safe where
 * the worlds are separate, and separate runners have separate worlds, so shards buy it safely. Discovered from the
 * workspace's apps, never hand-listed, so a renamed or added app needs no edit to the workflow.
 *
 * With `count` over 1 (or an app's own `sssb.e2eShards`), the ordinary projects' shard is that many shards, each running
 * Playwright's `--shard` over them; the destructive project's stays one, never split.
 * @param {string} root
 * @param {string[]} [apps]
 * @param {number} [count]
 */
export function e2eShards(root, apps = workspaceApps(root), count = 1) {
    /** @type {{ name: string, app: string, project?: string, part?: string, run: string }[]} */
    const shards = []
    const labels = appLabels(root, apps)
    for (const app of apps) {
        const config = PLAYWRIGHT_CONFIGS.map((name) => path.join(root, app, name)).find((file) => existsSync(file))
        if (!config) continue
        const name = labels.get(app) ?? app
        const base = `pnpm exec sssb ci e2e --app ${app}`
        const destructive = /name:\s*['"]destructive['"]/.test(readFileSync(config, 'utf8'))
        const project = destructive ? '!destructive' : undefined
        const run = project === undefined ? base : `${base} --project '${project}'`
        const total = e2eShardCount(root, app, count)
        for (let i = 1; i <= total; i++) {
            const part = total === 1 ? undefined : `${i}/${total}`
            shards.push({
                // No `/`: a shard's name is part of its artifacts' names.
                name: part === undefined ? name : `${name}-${i}-of-${total}`,
                app,
                ...(project === undefined ? {} : { project }),
                ...(part === undefined ? {} : { part }),
                run: part === undefined ? run : `${run} --shard ${part}`,
            })
        }
        if (destructive) {
            shards.push({
                name: `${name}-destructive`,
                app,
                project: 'destructive',
                run: `${base} --project destructive`,
            })
        }
    }
    // Shard names name CI jobs and their report artifacts, so they must be unique: an app's `-destructive` shard could
    // meet another app labelled that way.
    /** @type {Set<string>} */
    const taken = new Set()
    for (const shard of shards) {
        const wanted = shard.name
        for (let n = 2; taken.has(shard.name); n++) shard.name = `${wanted}-${n}`
        taken.add(shard.name)
    }
    return shards
}

/**
 * A Playwright reporter that writes, for `--list`, every project the config declares (its name, dependencies and
 * teardown, which the JSON reporter leaves out), the projects whose tests the run reaches, and those with a test that is
 * not declared skipped, to the file
 * `SSSB_PLAYWRIGHT_LISTING` names. Written to a temporary directory with the listing file, run by the app's own Playwright, and printing nothing.
 */
const LISTING_REPORTER = `module.exports = class {
    printsToStdio() { return false }
    onBegin(config, suite) {
        const projects = config.projects.map((p) => ({ name: p.name, dependencies: p.dependencies ?? [], teardown: p.teardown ?? null }))
        const named = (tests) => [...new Set(tests.map((t) => { let s = t.parent; while (s && !s.project()) s = s.parent; return s?.project()?.name }))]
        const reached = named(suite.allTests())
        const runnable = named(suite.allTests().filter((t) => t.expectedStatus !== 'skipped'))
        require('node:fs').writeFileSync(process.env.SSSB_PLAYWRIGHT_LISTING, JSON.stringify({ projects, reached, runnable }))
    }
}
`

/**
 * What Playwright lists for an app with these flags (`playwright test --list`, which loads the config and the test files
 * and starts no web server): every project the config declares, with its dependencies and teardown, and the names of
 * those whose tests the run would reach, in the config's order. Read through `LISTING_REPORTER` from a file of its own,
 * never stdout, which the config's own code (a `console.log`, a dotenv banner) can write to. Fails rather than guess when
 * Playwright cannot list them. A project with no name (a config with no `projects`) is listed as ''.
 * @param {string} appDir
 * @param {string[]} flags
 * @returns {{ projects: { name: string, dependencies: string[], teardown: string | null }[], ran: string[], runnable: string[] }}
 */
function playwrightListing(appDir, flags) {
    const dir = mkdtempSync(path.join(tmpdir(), 'sssb-ci-list-'))
    const reporter = path.join(dir, 'listing-reporter.cjs')
    const file = path.join(dir, 'listing.json')
    try {
        writeFileSync(reporter, LISTING_REPORTER)
        const listing = spawnSync(
            'pnpm',
            ['exec', 'playwright', 'test', '--list', `--reporter=${reporter}`, ...flags],
            {
                cwd: appDir,
                encoding: 'utf8',
                env: { ...process.env, SSSB_PLAYWRIGHT_LISTING: file },
                maxBuffer: 256 * 1024 * 1024,
            },
        )
        /** @type {{ projects?: unknown, reached?: unknown, runnable?: unknown } | undefined} */
        let report
        try {
            report = JSON.parse(readFileSync(file, 'utf8'))
        } catch {
            report = undefined
        }
        const projects = report?.projects
        const reached = report?.reached
        const runnable = report?.runnable
        if (listing.status !== 0 || !Array.isArray(projects) || !Array.isArray(reached) || !Array.isArray(runnable)) {
            throw new UsageError(
                `sssb ci e2e: Playwright could not list ${appDir}'s projects (exit ${listing.status})\n${listing.stderr ?? ''}` +
                    'A listing runs no `globalSetup`, so a spec that reads, as it loads, what that writes cannot be listed',
            )
        }
        const listed = projects.map((p) => ({
            name: typeof p?.name === 'string' ? p.name : '',
            dependencies: Array.isArray(p?.dependencies)
                ? p.dependencies.filter((/** @type {unknown} */ d) => typeof d === 'string')
                : [],
            teardown: typeof p?.teardown === 'string' ? p.teardown : null,
        }))
        /** @param {unknown[]} names in the config's order */
        const inOrder = (names) => [...new Set(listed.map((p) => p.name))].filter((name) => names.includes(name))
        return { projects: listed, ran: inOrder(reached), runnable: inOrder(runnable) }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

/**
 * The apps with a static demo (a `build:demo-static` script), each named as its e2e shard is.
 * @param {string} root
 * @param {string[]} apps
 * @returns {{ name: string, app: string }[]}
 */
export function demoApps(root, apps) {
    const labels = appLabels(root, apps)
    return apps
        .filter((app) => readJson(path.join(root, app, 'package.json')).scripts?.['build:demo-static'])
        .map((app) => ({ name: labels.get(app) ?? app, app }))
}

/**
 * Runs `playwright test` with these flags on one shard of n. Playwright gives a shard whole files (whole tests under
 * `fullyParallel`), by where each starts in the run's order, so a suite with fewer of them than shards, or one far larger
 * than the rest, leaves a shard with nothing, or with skipped tests alone, which Playwright passes with exit 0: listed
 * first, and failed here (a skip a test decides while it runs shows in no listing). A project that another depends on is
 * never split: it runs whole in each shard that has a test of a dependent, as a set-up project must, and the log says so.
 * A shard that would run a `destructive` project is refused: the matrix gives that project a job of its own only when it
 * finds the name written in the config's text.
 * @param {string} appDir
 * @param {string[]} flags
 * @param {{ index: number, count: number }} shard
 */
function runShard(appDir, flags, shard) {
    const at = `--shard=${shard.index}/${shard.count}`
    const where = `shard ${shard.index}/${shard.count} of ${appDir}`
    const { projects, ran, runnable } = playwrightListing(appDir, [...flags, at])
    if (ran.includes('destructive')) {
        throw new UsageError(
            `sssb ci e2e: ${where} would run its \`destructive\` project, whose specs share one world and are never split. ` +
                "Write `name: 'destructive'` literally in the app's Playwright config, so that it gets a job of its own",
        )
    }
    const among = projects.filter((p) => ran.includes(p.name))
    const whole = ran.filter((name) => among.some((p) => p.dependencies.includes(name)))
    const teardowns = among.flatMap((p) => p.teardown ?? [])
    // The shard's own tests are the split's: not a set-up's or a teardown's, which come along with them.
    if (!runnable.some((name) => !whole.includes(name) && !teardowns.includes(name))) {
        throw new UsageError(
            `sssb ci e2e: ${where} has no test to run (none, or skipped ones alone), and a job that ran nothing is not green. ` +
                'Playwright splits by file (by test under `fullyParallel`): ask for fewer shards (the `e2e-shards` input, or ' +
                "`sssb.e2eShards` in the app's package.json), split its largest spec file, or set `fullyParallel`",
        )
    }
    if (whole.length > 0) {
        console.log(
            `sssb ci e2e: ${whole.join(', ')}: a dependency of another project, so it runs whole in every shard that has a test of one that depends on it, never split`,
        )
    }
    // `--forbid-only`: a listing counts the tests a committed `.only` then drops, which could leave this shard with none.
    return sh(appDir, ['pnpm', 'exec', 'playwright', 'test', ...flags, at, '--forbid-only'])
}

/** The configs a bare `playwright test` finds by itself. */
const DEFAULT_CONFIG = /^(\.\/)?playwright\.config\.[cm]?[jt]s$/

/**
 * The config a command hands Playwright, or null: `-c x`, `-cx`, `--config x` or `--config=x` after the word
 * `playwright`, since a `-c` before it is another program's (`sh -c`, `dotenv -c`).
 * @param {string[]} words
 */
function namedConfig(words) {
    const at = words.findIndex((word) => /(^|\/)playwright$/.test(word))
    for (let i = at + 1; at >= 0 && i < words.length; i++) {
        const match = /^(?:--config(?:=|$)|-c=?)(.*)$/.exec(words[i] ?? '')
        if (match) return match[1] || (words[i + 1] ?? '')
    }
    return null
}

/**
 * A split app that has no `destructive` project runs Playwright itself where it ran `test:e2e`, so anything else the
 * script does is left out, and so are its `pretest:e2e` and `posttest:e2e`, which `pnpm run` runs around it. A script of
 * several commands, or one with a config of its own, is refused: the shards would leave its other tests out and pass. Anything
 * else that is left out is said (a GitHub Actions annotation on CI), but for the telemetry switch, which the workflow
 * sets itself: any other variable may change which tests there are.
 * @param {string} appDir
 */
function judgeScriptLeftOut(appDir) {
    const scripts = readJson(path.join(appDir, 'package.json')).scripts ?? {}
    const script = scripts['test:e2e']
    if (typeof script === 'string') {
        // A redirection's `&` (`2>&1`, `&> log`) separates no commands.
        const commands = shellSegments(script.replace(/\d*>&[\d-]|&>>?/g, ' '))
        const config = commands.map(namedConfig).find((value) => value !== null && !DEFAULT_CONFIG.test(value))
        if (commands.length > 1 || config !== undefined) {
            throw new UsageError(
                `sssb ci e2e: ${appDir}'s \`test:e2e\` (${script}) ` +
                    (config === undefined ? 'is several commands' : `runs a config of its own (${config})`) +
                    ', and a shard runs `playwright test` alone, so what else the script does would be left out of a green ' +
                    'job. Make it one `playwright test` over the default config: another suite can be a project of it, ' +
                    "set-up goes in the config's `webServer` or `globalSetup`, and another check in a job of your own. Or do " +
                    'not split this app (`"sssb": { "e2eShards": 1 }` in its package.json)',
            )
        }
    }
    const bare = /^(NEXT_TELEMETRY_DISABLED=\S*\s+)*((pnpm exec|npx)\s+)?playwright test$/
    const left = [
        ...(typeof script === 'string' && !bare.test(script.trim()) ? [`\`test:e2e\` (${script})`] : []),
        ...['pretest:e2e', 'posttest:e2e'].filter((name) => scripts[name] !== undefined).map((name) => `\`${name}\``),
    ]
    if (left.length === 0) return
    const note = `the shards run \`playwright test\`, not ${appDir}'s ${left.join(' and ')}: whatever else that does is not run`
    console.log(process.env['GITHUB_ACTIONS'] ? `::warning title=sssb ci::${note}` : `WARNING: ${note}`)
}

/** @param {string} line */
function output(line) {
    const file = process.env['GITHUB_OUTPUT']
    if (file) appendFileSync(file, `${line}\n`)
}

/**
 * The root package.json's scripts, and the one a job needs, which must exist: a job does not pass by finding
 * nothing to run.
 * @param {string} root
 * @param {string} job
 * @param {string[]} names the first of these the workspace defines is run
 */
function rootScript(root, job, names) {
    const scripts = readJson(path.join(root, 'package.json')).scripts ?? {}
    const found = names.find((name) => typeof scripts[name] === 'string')
    if (!found) {
        throw new UsageError(
            `sssb ci ${job}: the workspace root's package.json has no ${names.map((n) => `\`${n}\``).join(' or ')} ` +
                'script, so this job has nothing to run (a check that ran nothing is not green)',
        )
    }
    return found
}

/** The unit run without coverage, for `--no-coverage`. */
const UNIT_RUN = ['test:unit']

/** Where Vitest's blob reporter writes a shard's report, and `vitest --merge-reports` reads them, by default. */
const BLOB_DIR = '.vitest-reports'

/**
 * The limit on each `vitest list` of CI's doctor run, where SSSB_DOCTOR_VITEST_TIMEOUT sets none: five times a bare
 * `sssb doctor`'s 120 s, which a listing on a shared runner has passed with every test passing (safeinsights/sssb#1303),
 * and a caller of app-checks.yml cannot set the variable. Doctor waits out one such limit at most, and both jobs that
 * run it have longer (`timeout-minutes` in app-checks.yml: 30 and 45).
 */
const CI_LIST_SECONDS = 600

/**
 * The most Vitest shards a unit run splits into, as app-checks.yml's `unit-shards` input allows.
 */
export const MAX_UNIT_SHARDS = 8

/**
 * A shard count: a whole number from 1 to MAX_UNIT_SHARDS.
 * @param {string} value
 * @param {string} what for the error
 */
function shardCount(value, what) {
    const count = /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN
    if (!(count >= 1 && count <= MAX_UNIT_SHARDS)) {
        throw new UsageError(`sssb ci: ${what} must be a whole number from 1 to ${MAX_UNIT_SHARDS}, not ${value}`)
    }
    return count
}

/**
 * `--shard <i>/<n>`: the i-th of n shards, 1 <= i <= n <= MAX_UNIT_SHARDS.
 * @param {string} value
 * @returns {{ index: number, count: number }}
 */
function parseShard(value) {
    const match = /^([^/]+)\/([^/]+)$/.exec(value)
    if (!match) throw new UsageError(`sssb ci: --shard takes <i>/<n>, not ${value}`)
    const count = shardCount(match[2] ?? '', 'the shard count')
    const index = /^[1-9][0-9]*$/.test(match[1] ?? '') ? Number(match[1]) : NaN
    if (!(index >= 1 && index <= count)) {
        throw new UsageError(`sssb ci: --shard ${value} names no shard: <i> must be a whole number from 1 to ${count}`)
    }
    return { index, count }
}

/**
 * What a shard of a split unit run adds to the unit script's Vitest command: the shard, and the blob report
 * `merge-unit` merges, beside the reporters a run without `--reporter` would have (Vitest's default, with
 * `github-actions` on GitHub Actions). A reporter on the command line replaces the config's `reporters`, keeping the
 * options the config gives a reporter of the same name, so a config's choice of other reporters does not reach a
 * shard. The blob report's path is given, as `--outputFile` (of the reporters here only blob writes a file), since a
 * config's own `outputFile`, string or object, or its `root` would otherwise move it; options a config gives a `blob`
 * reporter of its own still would, and the shard's upload then fails for want of the file. And a
 * shard checks no coverage thresholds: its coverage is of its own files, every other included file counting as
 * uncovered, so a threshold the whole run meets would fail every shard; `merge-unit` checks them on the merged
 * coverage. One shard of one is the whole run, and adds nothing.
 * @param {{ index: number, count: number }} shard
 * @param {string} root the workspace root, where `merge-unit` looks for the reports
 * @param {NodeJS.ProcessEnv} env
 */
export function shardArgs(shard, root, env = process.env) {
    if (shard.count === 1) return []
    return [
        `--shard=${shard.index}/${shard.count}`,
        '--reporter=default',
        ...(env['GITHUB_ACTIONS'] === 'true' ? ['--reporter=github-actions'] : []),
        '--reporter=blob',
        `--outputFile=${path.join(root, BLOB_DIR, `blob-${shard.index}-${shard.count}.json`)}`,
        '--no-coverage.thresholds',
    ]
}

/**
 * Runs one of this package's commands in this process, as `sssb <command> <args>` would. A usage error (an app the
 * command cannot check) is printed and counts as a failure, so the steps after it still run.
 * @param {string} root
 * @param {string} command
 * @param {(args: string[]) => Promise<number>} runCommand
 * @param {string[]} args
 * @returns {Promise<number>}
 */
async function inProcess(root, command, runCommand, args) {
    console.log(
        `\n$ (${root}) sssb ${command} ${args.map((arg) => (arg.startsWith('--') ? arg : path.relative(root, arg) || '.')).join(' ')}`,
    )
    try {
        return await runCommand(args)
    } catch (error) {
        if (!(error instanceof UsageError)) throw error
        console.error(error.message)
        return 1
    }
}

/** @param {string[]} args */
export async function run(args) {
    const [job, ...rest] = args
    if (job === 'e2e-shards' || job === 'matrix') {
        const listed = takeOption(rest, '--apps')
        const countValue = takeOption(rest, '--e2e-shards') || undefined
        if (rest.length > 0) throw new UsageError(`usage: sssb ci ${job} [--apps <dirs>] [--e2e-shards <n>]`)
        const count = countValue === undefined ? 1 : shardCount(countValue, '--e2e-shards')
        const root = workspaceRootOf(process.cwd())
        const apps = appsOf(root, listed)
        if (apps.length === 0) throw new UsageError(`sssb ci ${job}: the workspace has no apps`)
        const shards = e2eShards(root, apps, count)
        const noE2e = apps.filter((app) => !shards.some((shard) => shard.app === app))
        if (noE2e.length > 0) {
            throw new UsageError(
                `sssb ci ${job}: ${noE2e.join(', ')} has no Playwright config (${PLAYWRIGHT_CONFIGS.join(', ')}), so its e2e would not run`,
            )
        }
        if (job === 'e2e-shards') {
            const matrix = JSON.stringify(shards)
            console.log(`computed matrix: ${matrix}`)
            output(`matrix=${matrix}`)
            return 0
        }
        // EVERY app the job covers has e2e and a static demo: one that lacks either would drop out of the matrix with
        // every check still green. (A matrix with no entries would fail its job in GitHub Actions without saying why.)
        const demos = demoApps(root, apps)
        const noDemo = apps.filter((app) => !demos.some((demo) => demo.app === app))
        if (noDemo.length > 0) {
            throw new UsageError(
                `sssb ci matrix: ${noDemo.join(', ')} has no build:demo-static script, so its static demo would not be checked`,
            )
        }
        console.log(`e2e shards: ${JSON.stringify(shards)}`)
        console.log(`static demos: ${JSON.stringify(demos)}`)
        output(`e2e=${JSON.stringify(shards)}`)
        output(`demo-static=${JSON.stringify(demos)}`)
        return 0
    }
    if (job === 'lint-typecheck-unit') {
        const usage =
            'usage: sssb ci lint-typecheck-unit [--apps <dirs>] [--only lint-typecheck | --only unit [--shard <i>/<n>]] [--no-coverage]'
        const listed = takeOption(rest, '--apps')
        // An empty `--only` or `--shard` is the option left out, as a workflow passes an input it left empty.
        const only = takeOption(rest, '--only') || undefined
        const shardValue = takeOption(rest, '--shard') || undefined
        const noCoverage = takeFlag(rest, '--no-coverage')
        if (rest.length > 0) throw new UsageError(usage)
        if (only !== undefined && only !== 'lint-typecheck' && only !== 'unit') {
            throw new UsageError(`sssb ci lint-typecheck-unit: --only is lint-typecheck or unit, not ${only}\n${usage}`)
        }
        const shard = shardValue === undefined ? undefined : parseShard(shardValue)
        if (shard !== undefined && only !== 'unit') {
            throw new UsageError(`sssb ci lint-typecheck-unit: --shard splits the unit tests, so it needs --only unit`)
        }
        const root = workspaceRootOf(process.cwd())
        // `discover` (`sssb ci matrix`) warns about apps left out, for the same list; one warning a run is enough.
        const apps = appsOf(root, listed, { warn: false })
        if (apps.length === 0) throw new UsageError('sssb ci lint-typecheck-unit: the workspace has no apps')
        // Every script this run needs is found before any runs: a job does not pass by finding nothing to run.
        /** @type {string[][]} */
        const steps = []
        if (only !== 'unit') {
            steps.push(['pnpm', 'run', rootScript(root, job, ['lint'])])
            steps.push(['pnpm', 'run', rootScript(root, job, ['typecheck'])])
        }
        if (only !== 'lint-typecheck') {
            // The coverage run is the unit run with coverage on; a workspace that defines it runs that one instead,
            // unless the caller wants no coverage, when the unit run must exist.
            const chosen = rootScript(root, job, ['test:coverage', 'test:unit'])
            const unit = noCoverage ? rootScript(root, job, UNIT_RUN) : chosen
            if (shard !== undefined && shard.count > 1) {
                // A stale report from an earlier run here would be merged as this shard's.
                rmSync(path.join(root, BLOB_DIR, `blob-${shard.index}-${shard.count}.json`), { force: true })
            }
            steps.push(['pnpm', 'run', unit, ...(shard === undefined ? [] : shardArgs(shard, root))])
        }
        // Every step runs, so one red step does not hide the others; the job fails if any did.
        let status = 0
        for (const command of steps) {
            const result = sh(root, command)
            status ||= result
        }
        // The checks are the lint-typecheck half's: the unit half ends with its tests.
        if (only === 'unit') return status
        // Each check runs even when one before it fails or cannot run: a usage error (an app that does not resolve the
        // plugin, say) fails that check and the job, and the next check still runs.
        /** @type {[string, (args: string[]) => Promise<number>, string[]][]} */
        const checks = []
        const { run: checkFences } = await import('./check-fences.js')
        for (const app of apps) checks.push(['check-fences', checkFences, ['--app', path.join(root, app)]])
        // ...and in every workspace package of the adopter's own, which an app may import by its name
        // (safeinsights/sssb#560): each held to `configs.package` through the config that lints it.
        checks.push(['check-fences', checkFences, ['--packages']])
        // ADR-0014 parts 2, 3 and 5 (P5). ONE doctor run checks every app of the workspace, whatever `--apps` lists:
        // one copy of each singleton, each app on its own seam, the @sssb packages in step, and the conformance suite's
        // checks under the config a bare `vitest` loads for each app. It runs for the first app, not the root, because
        // an adopter's root need not resolve @sssb/kit. Then, in each app, no e2e spec reaching the kit other than
        // through @sssb/kit/testing/e2e.
        // The walk is held to every app the job fans out over, as a bare `sssb doctor` at the root holds it to every app
        // the workspace names: an app the workspace's packages do not reach fails here, with doctor's own line.
        const { doctorFor } = await import('./doctor.js')
        const named = apps.map((app) => path.join(root, app))
        const doctor = async () =>
            doctorFor({ dir: path.join(root, apps[0] ?? '.'), defaulted: false, named, listSeconds: CI_LIST_SECONDS })
        checks.push(['doctor', doctor, ['--app', path.join(root, apps[0] ?? '.')]])
        const { run: checkE2e } = await import('./check-e2e.js')
        for (const app of apps) checks.push(['check-e2e', checkE2e, ['--app', path.join(root, app)]])
        for (const [command, runCommand, commandArgs] of checks) {
            const result = await inProcess(root, command, runCommand, commandArgs)
            status ||= result
        }
        return status
    }
    if (job === 'merge-unit') {
        const shardsValue = takeOption(rest, '--shards')
        const noCoverage = takeFlag(rest, '--no-coverage')
        if (shardsValue === undefined || rest.length > 0) {
            throw new UsageError('usage: sssb ci merge-unit --shards <n> [--no-coverage]')
        }
        const count = shardCount(shardsValue, '--shards')
        if (count < 2) throw new UsageError('sssb ci merge-unit: one shard is the whole run, with nothing to merge')
        const root = workspaceRootOf(process.cwd())
        // The shards ran the coverage run when the workspace defines one and they were not told otherwise, as
        // `lint-typecheck-unit` chooses above.
        const coverage =
            !noCoverage && typeof readJson(path.join(root, 'package.json')).scripts?.['test:coverage'] === 'string'
        // Exactly the n shards' reports: one missing is a shard that reported nothing, and one more is a report this
        // run did not write, either of which would make the merged report a different run's.
        const expected = Array.from({ length: count }, (_, i) => `blob-${i + 1}-${count}.json`)
        const dir = path.join(root, BLOB_DIR)
        const found = existsSync(dir) ? readdirSync(dir).sort() : []
        const missing = expected.filter((file) => !found.includes(file))
        const unexpected = found.filter((file) => !expected.includes(file))
        if (missing.length > 0 || unexpected.length > 0) {
            throw new UsageError(
                `sssb ci merge-unit: ${BLOB_DIR} should hold exactly ${expected.join(', ')}` +
                    (missing.length > 0 ? `; missing ${missing.join(', ')}` : '') +
                    (unexpected.length > 0 ? `; also holds ${unexpected.join(', ')}` : ''),
            )
        }
        // The workspace's own Vitest and config, so the merged run reports through the config's reporters and, with
        // the coverage run, writes the coverage report the config asks for.
        return sh(root, ['pnpm', 'exec', 'vitest', '--merge-reports', BLOB_DIR, ...(coverage ? ['--coverage'] : [])])
    }
    if (job === 'contract') {
        if (rest.length > 0) throw new UsageError('usage: sssb ci contract')
        const root = workspaceRootOf(process.cwd())
        return sh(root, ['pnpm', 'run', rootScript(root, job, ['test:contract'])])
    }
    if (job === 'synth') {
        const filter = takeOption(rest, '--filter')
        if (filter === undefined || rest.length > 0) throw new UsageError('usage: sssb ci synth --filter <selector>')
        const root = workspaceRootOf(process.cwd())
        // EVERY package the selector matches has a `synth` script: pnpm's recursive run skips one that does not, and
        // fails only when none has it. --fail-if-no-match: a selector that names no package fails too.
        const listing = spawnSync('pnpm', ['--filter', filter, 'list', '--depth', '-1', '--json'], {
            cwd: root,
            encoding: 'utf8',
        })
        if (listing.status !== 0)
            throw new UsageError(
                `sssb ci synth: pnpm could not list --filter ${filter}\n${listing.stdout}${listing.stderr}`,
            )
        /** @type {{ path: string }[]} */
        const matched = JSON.parse(listing.stdout || '[]')
        if (matched.length === 0) throw new UsageError(`sssb ci synth: --filter ${filter} matches no package`)
        const noSynth = matched.filter(
            (pkg) => typeof readJson(path.join(pkg.path, 'package.json')).scripts?.synth !== 'string',
        )
        if (noSynth.length > 0) {
            throw new UsageError(
                `sssb ci synth: ${noSynth.map((pkg) => path.relative(root, pkg.path)).join(', ')} has no synth script`,
            )
        }
        return sh(root, ['pnpm', '--filter', filter, '--fail-if-no-match', 'run', 'synth'])
    }
    if (job === 'e2e') {
        const appDir = takeAppDir(rest)
        const project = takeOption(rest, '--project')
        const shardValue = takeOption(rest, '--shard') || undefined
        if (rest.length > 0) {
            throw new UsageError('usage: sssb ci e2e --app <dir> [--project <name>] [--shard <i>/<n>]')
        }
        const parsed = shardValue === undefined ? undefined : parseShard(shardValue)
        // One shard of one is the whole run.
        const shard = parsed === undefined || parsed.count === 1 ? undefined : parsed
        if (shard !== undefined && project === 'destructive') {
            throw new UsageError(
                "sssb ci e2e: the destructive project's specs share one world, so it is a shard of its own, never split",
            )
        }
        // The app's own script, unless the run is split: `--shard` on a script of several commands would reach only one.
        if (project === undefined && shard !== undefined) {
            judgeScriptLeftOut(appDir)
            return runShard(appDir, [], shard)
        }
        if (project === undefined) return sh(appDir, ['pnpm', 'run', 'test:e2e'])
        if (project.startsWith('!')) {
            // Every project but one: the shard beside an app's destructive one (safeinsights/sssb#445). Taken from
            // Playwright's own listings, never the config's text: the projects a bare `playwright test` runs (its
            // `default: false` ones stay out, as they do in an app that does not split), less the one; then listed
            // again with exactly those flags, which must reach none of the excluded project's tests. A dependency on it,
            // a name that matches it case-insensitively and a `*` in a name all would, and the shard refuses.
            const except = project.slice(1)
            const declared = playwrightListing(appDir, [])
            if (declared.projects.some((p) => p.name === '')) {
                throw new UsageError(
                    `sssb ci e2e: ${appDir} declares a Playwright project with no name, which this shard will not select by an empty --project=`,
                )
            }
            if (!declared.projects.some((p) => p.name === except)) {
                throw new UsageError(`sssb ci e2e: ${appDir} has no Playwright project named ${except}`)
            }
            // A teardown runs after the project that names it, when that project runs; Playwright brings it along. So
            // a teardown whose owner the run reaches is not named itself, and the excluded project's must not run here,
            // beside the tests it tears down. Nor can the destructive shard run it: its `--no-deps` drops teardowns
            // too. Rather than leave it in no shard, the shard refuses. A teardown whose owner the run does not reach is
            // run as a root by a bare run, and is named like any other project.
            const teardownOf = new Map(declared.projects.flatMap((p) => (p.teardown ? [[p.name, p.teardown]] : [])))
            const ownTeardown = teardownOf.get(except)
            if (ownTeardown !== undefined) {
                throw new UsageError(
                    `sssb ci e2e: ${appDir}'s ${except} project declares a teardown (${ownTeardown}), which no shard can run after it: its shard runs with --no-deps, and this one runs beside it`,
                )
            }
            const broughtAlong = new Set(declared.ran.flatMap((name) => teardownOf.get(name) ?? []))
            const rest = declared.ran.filter((name) => name !== except && !broughtAlong.has(name))
            if (rest.length === 0) {
                throw new UsageError(
                    `sssb ci e2e: ${appDir} has no Playwright project but ${except} that a bare \`playwright test\` runs, so this shard would run nothing`,
                )
            }
            const flags = rest.map((name) => `--project=${name}`)
            if (playwrightListing(appDir, flags).ran.includes(except)) {
                throw new UsageError(
                    `sssb ci e2e: in ${appDir}, ${flags.join(' ')} would also run ${except}'s tests (a project depends on it, or a name matches it): this shard runs beside ${except}'s, so it would race it`,
                )
            }
            console.log(`sssb ci e2e: projects ${rest.join(', ')} (every one a bare run runs, but ${except})`)
            if (shard !== undefined) return runShard(appDir, flags, shard)
            return sh(appDir, ['pnpm', 'exec', 'playwright', 'test', ...flags])
        }
        if (shard !== undefined) return runShard(appDir, [`--project=${project}`], shard)
        const extra = project === 'destructive' ? ['--workers=1', '--no-deps'] : []
        return sh(appDir, ['pnpm', 'exec', 'playwright', 'test', `--project=${project}`, ...extra])
    }
    if (job === 'demo-static') {
        const named = rest.includes('--app') ? [takeAppDir(rest)] : undefined
        if (rest.length > 0) throw new UsageError('usage: sssb ci demo-static [--app <dir>]')
        const root = workspaceRootOf(process.cwd())
        const apps = (named ?? workspaceApps(root).map((app) => path.join(root, app))).filter(
            (dir) => readJson(path.join(dir, 'package.json')).scripts?.['build:demo-static'],
        )
        if (apps.length === 0) throw new UsageError('sssb ci demo-static: no app has a build:demo-static script')
        for (const step of ['build:demo-static', 'check:demo-size', 'e2e:demo-static']) {
            for (const dir of apps) {
                const status = sh(dir, ['pnpm', 'run', step])
                if (status !== 0) return status
            }
        }
        return 0
    }
    throw new UsageError(
        'usage: sssb ci <lint-typecheck-unit | merge-unit | contract | matrix | e2e-shards | e2e | demo-static | synth>',
    )
}
