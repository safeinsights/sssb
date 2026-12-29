// @ts-check
// `sssb doctor`'s check of the versions of `@sssb/kit`'s peers against the ranges the installed kit declares
// (safeinsights/sssb#1321): pnpm only warns about a peer outside its range, and installs it. Apart from
// doctor-checks.js because it takes the `semver` package, and commands that run with nothing installed load that module.
import path from 'node:path'
import semver from 'semver'
import { readJson } from '../app.js'
import { printable } from './doctor-checks.js'

const PGLITE = '@electric-sql/pglite'

/**
 * A peer whose range says never to install a version above it: a world one pglite major wrote is not opened by another,
 * and only the majors SSSB has tested are in the range.
 */
const NEVER_ABOVE = new Set([PGLITE])

/** The dependency fields `pnpm add` keeps a package in once it is there. */
const FIELDS = /** @type {const} */ (['dependencies', 'devDependencies', 'optionalDependencies'])

/**
 * The spec the `package.json` of `dir` declares `name` with, or null.
 * @param {string} dir
 * @param {string} name
 * @returns {string | null}
 */
function declaredSpec(dir, name) {
    const manifest = readJson(path.join(dir, 'package.json'))
    for (const field of FIELDS) {
        const spec = manifest[field]?.[name]
        if (typeof spec === 'string') return spec
    }
    return null
}

/** A word for a command someone copies, quoted where a shell would read more into it. */
const word = (/** @type {string} */ value) =>
    /^[\w./@-]+$/.test(value) ? value : `'${printable(value).replaceAll("'", "'\\''")}'`

/**
 * What moves the app's copy of `name` to `range`: `pnpm add` where the app or the root declares it (pnpm keeps it in the
 * field it is in), or the catalog's entry, where the declaration names one.
 * @param {string} root
 * @param {string} app
 * @param {string} name
 * @param {string} range
 * @returns {string}
 */
export function updateCommand(root, app, name, range) {
    const own = declaredSpec(app, name)
    const shared = own === null && app !== root ? declaredSpec(root, name) : null
    if ((own ?? shared)?.startsWith('catalog:'))
        return `set ${name} to ${range} in pnpm-workspace.yaml's catalog, then pnpm install`
    const atRoot = app === root || shared !== null
    const manifest = atRoot ? null : readJson(path.join(app, 'package.json'))
    const target = atRoot
        ? app === root
            ? ''
            : ' -w'
        : ` --filter ${word(typeof manifest.name === 'string' ? manifest.name : `./${path.relative(root, app)}`)}`
    return `pnpm${target} add ${word(`${name}@${range}`)}`
}

/**
 * Each peer the app's copy of which is outside the kit's declared range. Below every version the range allows fails.
 * Outside it otherwise (above it, or between its parts) is reported, never failed, since a new minor is usually fine,
 * but for pglite, which fails. An optional peer the app does not install is not looked at; a copy whose version cannot
 * be read is reported.
 * @param {{
 *   root: string,
 *   app: string,
 *   kitVersion: string,
 *   ranges: Record<string, string>,
 *   found: (name: string) => string | null,
 * }} input `ranges`: the kit manifest's `peerDependencies`; `found`: the directory of the app's copy of a package, or
 *   null when it has none
 * @returns {{ problems: string[], reports: string[] }}
 */
export function peerRangeProblems({ root, app, kitVersion, ranges, found }) {
    /** @type {string[]} */
    const problems = []
    /** @type {string[]} */
    const reports = []
    for (const [name, range] of Object.entries(ranges)) {
        const dir = found(name)
        if (dir === null) continue
        const version = semver.valid(readJson(path.join(dir, 'package.json')).version)
        if (version === null || semver.validRange(range) === null) {
            reports.push(`${name}: not compared: ${version === null ? 'its package.json has no version' : range}`)
            continue
        }
        if (semver.satisfies(version, range)) continue
        const parts = range.split('||').map((part) => part.trim())
        const below = semver.ltr(version, range)
        const where = below ? 'below' : semver.gtr(version, range) ? 'above' : 'outside'
        const said = `${name} ${version} is ${where} ${range}, the range @sssb/kit ${kitVersion} declares`
        // Up to the range's lowest part from below it, to its newest from anywhere else.
        const target = /** @type {string} */ (below ? parts[0] : parts.at(-1))
        const command = updateCommand(root, app, name, target)
        const moves = semver.minor(version) !== semver.minVersion(target)?.minor
        const reset =
            name === PGLITE && moves
                ? ', then delete .data/pglite: a world one pglite release wrote is not opened by another'
                : ''
        if (below || NEVER_ABOVE.has(name)) problems.push(`${said}: ${command}${reset}`)
        else reports.push(`${said} (reported, not failed: SSSB has not tested it; to move back: ${command})`)
    }
    return { problems, reports }
}
