// @ts-check
// Per-checkout ports, so two agent sessions in two git worktrees can run dev servers and e2e suites at the same
// time without silently driving each other's app.
//
// The failure this prevents is recorded three times in SSSB's docs/build-notes.md: Playwright's webServer sets
// `reuseExistingServer: !CI`, so a `next dev` that another worktree left on :3000 is ADOPTED rather than replaced,
// and the suite quietly tests someone else's build. The symptoms look exactly like product defects, the tell is
// easy to miss (no `[WebServer]` startup lines in the log), and it has burned multiple full verify runs.
//
// Two properties this derivation must have, and one it must not:
//
//   * PURE FUNCTION OF THE CHECKOUT PATH, not a scan for a free port. An app's `test:e2e` may run several
//     `playwright test` invocations and all must land on the same port. A free-port scan could disagree between
//     them; a hash cannot.
//   * STABLE ACROSS PROCESSES. The package script that starts the server and the Playwright config that points
//     at it compute it independently: they agree only because neither one guesses.
//   * NOT applied to a main checkout. It keeps the documented defaults, so every runbook that names :3000 or
//     :3100 stays true for the person reading it. Only a linked git worktree derives: one whose `.git` (at the
//     checkout's root or the nearest above it) is a FILE pointing into the main repository's `.git/worktrees/`,
//     which is what `git worktree add` writes wherever the worktree is, and, read from the path alone, any checkout
//     under `.claude/worktrees/` (Claude Code's own, and a checkout that does not exist yet). A submodule's `.git` is
//     a file too, pointing into `.git/modules/`, and keeps the defaults.
//
// An explicit env var always wins, which is what makes an isolated one-off run possible without editing
// anything: `SHOWCASE_PORT=3210 pnpm dev`.
//
// A SERVICE is one of the built-ins below, named by a string, or a SLOT an app declares for itself in its package.json,
// `"sssb": { "port": { "name": "ledger", "default": 3800 } }`. Every app of a workspace needs a slot of its own, since two
// apps on one slot bind one port (`@sssb/create` and `sssb add-app` give each app a slot named for it, and an app
// generated before keeps the built-in `starter`). A custom slot follows the same three rules: its
// variable is `LEDGER_PORT`, a main checkout gets its `default`, and a linked worktree derives from a band the
// built-ins do not use (CUSTOM_BAND), keyed on the name as well as the checkout so two slots of one worktree differ.
//
// THIS MODULE MUST PARSE AS BOTH ESM AND CJS, which rules out `import.meta` and `__dirname` alike: Playwright
// compiles `playwright.config.ts`, and everything it imports from outside node_modules, to CommonJS, where
// `import.meta` is a syntax error at config-load time that takes the whole suite with it. Inside SSSB's own
// repository this package is a workspace link, so its real path is outside node_modules and Playwright compiles
// it. Walking up from the working directory is the portable option.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * The checkout's root: the nearest directory holding `pnpm-workspace.yaml`, else (a repository that is one package,
 * with no workspace file) the nearest holding `.git`, else the working directory itself.
 * @param {string} start
 */
function findCheckoutRoot(start) {
    for (const marker of ['pnpm-workspace.yaml', '.git']) {
        for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
            if (existsSync(path.join(dir, marker))) return dir
            if (path.dirname(dir) === dir) break
        }
    }
    return path.resolve(start)
}

/**
 * Wide enough that a handful of concurrent worktrees rarely collide (4 worktrees over 200 slots is ~3%), narrow
 * enough to stay in a memorable band. A collision is not silent: the second server fails to bind, which is a
 * loud EADDRINUSE rather than the quiet wrong-app adoption above.
 */
const SLOTS = 200

/**
 * The port services. They are SSSB's two reference apps' slots plus two tools. An app `@sssb/create` writes declares a
 * slot of its own instead (named for its slug), and one generated before it did keeps `starter`. Derived showcase and
 * starter ports share a slot and sit adjacent (3200/3201, 3202/3203, …) so one session's pair never straddles
 * another's. No derived band overlaps the defaults.
 * @type {Record<string, { env: string, fallback: number, derive: (slot: number) => number }>}
 */
const SERVICES = {
    showcase: { env: 'SHOWCASE_PORT', fallback: 3000, derive: (slot) => 3200 + slot * 2 },
    starter: { env: 'STARTER_PORT', fallback: 3100, derive: (slot) => 3201 + slot * 2 },
    ladle: { env: 'LADLE_PORT', fallback: 61000, derive: (slot) => 61001 + slot },
    contractPg: { env: 'CONTRACT_PG_PORT', fallback: 5439, derive: (slot) => 5440 + slot },
}

/**
 * @param {string} root
 * @param {string} [name] a custom slot's name, which keys its port as well as the checkout, so two custom slots in
 *   one worktree get different ports. The built-in services pass none and key on the checkout alone, as they always have.
 */
function hashOf(root, name) {
    // Any stable spread works; sha1 is here for distribution, not for security.
    return createHash('sha1')
        .update(name === undefined ? root : `${root}\0${name}`)
        .digest()
        .readUInt32BE(0)
}

/** @param {string} root */
const slotFor = (root) => hashOf(root) % SLOTS

/**
 * The band a custom slot's derived port comes from in a linked worktree: 10000 ports, so two custom slots of one
 * worktree collide about once in ten thousand (a loud EADDRINUSE, never a silent adoption). Clear of every built-in
 * default and derived band (3000, 3100, 3200-3599, 5439-5639, 61000-61200), and below Linux's ephemeral range (32768)
 * and macOS's (49152), so the OS never hands one of these to an outbound connection.
 */
const CUSTOM_BAND = { start: 20000, size: 10000 }

/** The highest port an app may declare as its main-checkout default: above it the OS hands ports out at random. */
const MAX_DECLARED_DEFAULT = 49151

/** The lowest: below it a port needs privileges. */
const MIN_DECLARED_DEFAULT = 1024

const CUSTOM_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const MAX_CUSTOM_NAME_LENGTH = 32

/** @param {string} name */
const customEnvVar = (name) => `${name.toUpperCase().replaceAll('-', '_')}_PORT`

/**
 * What already holds `port` (a built-in default, a built-in derived band or the custom band), or null.
 * @param {number} port
 * @returns {string | null}
 */
function reservedFor(port) {
    for (const [name, spec] of Object.entries(SERVICES)) {
        if (port === spec.fallback) return `the default of the built-in "${name}"`
        if (port >= spec.derive(0) && port <= spec.derive(SLOTS - 1)) {
            return `inside the derived worktree ports of the built-in "${name}"`
        }
    }
    if (port >= CUSTOM_BAND.start && port < CUSTOM_BAND.start + CUSTOM_BAND.size) {
        return 'inside the derived worktree ports of custom slots'
    }
    return null
}

/** @type {import('./ports.d.ts').parsePortDeclaration} */
export function parsePortDeclaration(value, where) {
    const at = where === undefined ? 'ports: ' : `ports: ${where}: `
    if (typeof value === 'string') {
        if (!Object.hasOwn(SERVICES, value)) {
            throw new Error(
                `${at}unknown service "${value}" (known: ${Object.keys(SERVICES).join(', ')}; or declare a slot of ` +
                    'your own, { "name": "<name>", "default": <port> })',
            )
        }
        return /** @type {import('./ports.d.ts').PortService} */ (value)
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(
            `${at}a port declaration is a service name or { "name": "<name>", "default": <port> }, got ${JSON.stringify(value)}`,
        )
    }
    const { name, default: fallback, ...rest } = /** @type {Record<string, unknown>} */ (value)
    if (Object.keys(rest).length > 0) {
        throw new Error(`${at}a port slot has only "name" and "default", not ${Object.keys(rest).join(', ')}`)
    }
    if (typeof name !== 'string' || !CUSTOM_NAME.test(name) || name.length > MAX_CUSTOM_NAME_LENGTH) {
        throw new Error(
            `${at}a port slot's name is lowercase words joined by "-", at most ${MAX_CUSTOM_NAME_LENGTH} characters ` +
                `(it names the <NAME>_PORT variable), got ${JSON.stringify(name)}`,
        )
    }
    const taken = Object.entries(SERVICES).find(([, spec]) => spec.env === customEnvVar(name))
    if (taken) {
        throw new Error(
            `${at}port slot "${name}" would read ${customEnvVar(name)}, the variable of the built-in service "${taken[0]}": pick another name`,
        )
    }
    if (
        typeof fallback !== 'number' ||
        !Number.isInteger(fallback) ||
        fallback < MIN_DECLARED_DEFAULT ||
        fallback > MAX_DECLARED_DEFAULT
    ) {
        throw new Error(
            `${at}port slot "${name}": "default" must be an integer from ${MIN_DECLARED_DEFAULT} to ${MAX_DECLARED_DEFAULT}, got ${JSON.stringify(fallback)}`,
        )
    }
    const holder = reservedFor(fallback)
    if (holder !== null) {
        throw new Error(`${at}port slot "${name}": default ${fallback} is ${holder}: pick a port outside SSSB's own`)
    }
    return { name, default: fallback }
}

/**
 * @param {import('./ports.d.ts').PortDeclaration} service
 * @returns {{ env: string, fallback: number, derive: (root: string) => number }}
 */
function specFor(service) {
    const declaration = parsePortDeclaration(service)
    if (typeof declaration === 'string') {
        const spec = SERVICES[declaration]
        return { env: spec.env, fallback: spec.fallback, derive: (root) => spec.derive(slotFor(root)) }
    }
    return {
        env: customEnvVar(declaration.name),
        fallback: declaration.default,
        derive: (root) => CUSTOM_BAND.start + (hashOf(root, declaration.name) % CUSTOM_BAND.size),
    }
}

/** @type {import('./ports.d.ts').readPortDeclaration} */
export function readPortDeclaration(appDir) {
    const file = path.join(appDir, 'package.json')
    let manifest
    try {
        manifest = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
        throw new Error(`ports: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`, {
            cause: error,
        })
    }
    const declared = manifest?.sssb?.port
    return declared === undefined ? undefined : parsePortDeclaration(declared, file)
}

/** @type {import('./ports.d.ts').portForRoot} */
export function portForRoot(root, service, env = process.env) {
    const spec = specFor(service)

    const override = env[spec.env]
    if (override) {
        const parsed = Number(override)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
            throw new Error(`ports: ${spec.env} must be a port number, got "${override}"`)
        }
        return parsed
    }

    return isLinkedWorktree(root) ? spec.derive(root) : spec.fallback
}

/** @type {import('./ports.d.ts').describePort} */
export function describePort(appDir, service, env = process.env) {
    const main = portForRoot(path.sep, service, {})
    const variable = specFor(service).env
    const root = findCheckoutRoot(appDir)
    const port = portForRoot(root, service, env)
    const why = env[variable]
        ? `from ${variable} (${main} in a main checkout without it)`
        : port !== main
          ? `derived for this linked worktree (${main} in a main checkout)`
          : "the slot's default in a main checkout"
    return { port, line: `port ${port}, ${why}` }
}

// The `gitdir:` line `git worktree add` writes into a linked worktree's `.git` file: a directory under the main
// repository's `.git/worktrees/`.
const LINKED_GITDIR = /^gitdir:\s*(.+?)\s*$/m
const WORKTREES_ENTRY = /[\\/]worktrees[\\/][^\\/]+[\\/]?$/

/**
 * Whether `root` is a linked git worktree: under `.claude/worktrees/` by its path alone, or with a `.git` FILE at it or
 * the nearest above it that points into a repository's `.git/worktrees/`. A main checkout's `.git` is a directory; a
 * submodule's is a file pointing into `.git/modules/`.
 * @param {string} root
 */
function isLinkedWorktree(root) {
    if (root.includes(`${path.sep}.claude${path.sep}worktrees${path.sep}`)) return true
    for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
        const git = path.join(dir, '.git')
        if (existsSync(git)) {
            if (!statSync(git).isFile()) return false
            try {
                const gitdir = LINKED_GITDIR.exec(readFileSync(git, 'utf8'))?.[1]
                return gitdir !== undefined && WORKTREES_ENTRY.test(gitdir)
            } catch {
                return false
            }
        }
        if (path.dirname(dir) === dir) return false
    }
}

/**
 * The app the working directory is in: the nearest directory at or above it whose package.json declares a port
 * (`"sssb": { "port": … }`), no higher than the checkout's root, so a package nested in the app (its `infra/`, say)
 * does not hide the app's slot. Undefined when there is none.
 * @param {string} start
 * @returns {string | undefined}
 */
function appDirOf(start) {
    const top = findCheckoutRoot(start)
    for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
        try {
            if (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))?.sssb?.port !== undefined) return dir
        } catch {
            // No package.json here, or not one that parses: not the app's, so keep looking.
        }
        if (dir === top || path.dirname(dir) === dir) return undefined
    }
}

/**
 * The declaration to use when a caller names none: the one the app the working directory is in makes (a Playwright
 * run, a test, a script from the app's own directory or below it).
 * @returns {import('./ports.d.ts').PortDeclaration}
 */
function declaredHere() {
    const appDir = appDirOf(process.cwd())
    const declared = appDir === undefined ? undefined : readPortDeclaration(appDir)
    if (declared === undefined) {
        throw new Error(
            `ports: no service named, and the app around ${process.cwd()} declares none ("sssb": { "port": … } in its ` +
                "package.json): name one, run this from the app's directory, or use originForApp(<the app's directory>)",
        )
    }
    return declared
}

/** The built-in services that are an APP's slot, as against the tools' (`ladle`, `contractPg`). */
const APP_SERVICES = ['showcase', 'starter']

/** @type {import('./ports.d.ts').foreignAppSlotProblem} */
export function foreignAppSlotProblem(service, declared) {
    if (typeof service !== 'string' || !APP_SERVICES.includes(service)) return null
    if (declared === undefined || typeof declared === 'string') return null
    return (
        `"${service}" is another app's port slot, and this app declares its own, "${declared.name}": ask for it by ` +
        `leaving the service out (originFor(), sssb port, sssb tick) or by name, and drop "${service}" from this app's ` +
        'scripts and Playwright config, or its dev server and its ticker and e2e run would use different ports'
    )
}

/** @type {import('./ports.d.ts').portFor} */
export function portFor(service) {
    // A service an app copied from the starter, `originFor('starter')`, would silently name the starter's port in an
    // app that declares a slot of its own: its dev server on its slot, its e2e run on another app's. Refused.
    const appDir = typeof service === 'string' && APP_SERVICES.includes(service) ? appDirOf(process.cwd()) : undefined
    if (appDir !== undefined) {
        const problem = foreignAppSlotProblem(service, readPortDeclaration(appDir))
        if (problem !== null) throw new Error(`ports: ${problem}`)
    }
    return portForRoot(findCheckoutRoot(process.cwd()), service ?? declaredHere())
}

/** @type {import('./ports.d.ts').originFor} */
export function originFor(service) {
    return `http://localhost:${portFor(service)}`
}

/** @type {import('./ports.d.ts').originForApp} */
export function originForApp(appDir) {
    const declared = readPortDeclaration(appDir)
    if (declared === undefined) {
        throw new Error(`ports: ${path.join(appDir, 'package.json')} declares no port service ("sssb": { "port": … })`)
    }
    // The real path, as `sssb port` sees it (a process's working directory is never a symlink): a worktree reached
    // through a link must derive the same port as the dev server it points the suite at.
    return `http://localhost:${portForRoot(findCheckoutRoot(realpathSync(appDir)), declared)}`
}

/** @type {import('./ports.d.ts').SERVICE_NAMES} */
export const SERVICE_NAMES = /** @type {import('./ports.d.ts').PortService[]} */ (Object.keys(SERVICES))
