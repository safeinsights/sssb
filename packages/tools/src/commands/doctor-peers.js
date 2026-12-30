// @ts-check
// `sssb doctor`'s check of the versions of `@sssb/kit`'s peers against the ranges the installed kit declares
// (safeinsights/sssb#1321): pnpm only warns about a peer outside its range, and installs it. Apart from
// doctor-checks.js because it takes the `semver` package, and commands that run with nothing installed load that module.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import semver from 'semver'
import { parse } from 'yaml'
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

/** What npm takes for a package's name, capitals of older names included, but one ending in `...`: a selector to pnpm. */
const PACKAGE_NAME = /^(?!.*\.\.\.$)(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i

/** A word for a command someone copies, quoted where a shell would read more into it. */
const word = (/** @type {string} */ value) =>
    /^[\w./@-]+$/.test(value) ? value : `'${printable(value).replaceAll("'", "'\\''")}'`

/**
 * What moves the app's copy of `name` to `range`: `pnpm add` where the app or the root declares it (pnpm keeps it in the
 * field it is in) or, where neither does, for the app; or the catalog's entry, where the declaration names one. An override in pnpm-workspace.yaml that
 * names the package is said beside it, since `pnpm install` puts an override's version back.
 * @param {string} root
 * @param {string} app
 * @param {string} name
 * @param {string} range
 * @returns {string}
 */
export function updateCommand(root, app, name, range) {
    const overrides = overridesOf(root, name)
    const note = overrides
        ? ` (pnpm-workspace.yaml overrides ${name}, as ${printable(overrides)}: where that holds this copy, raise or remove it, or it comes back)`
        : ''
    const own = declaredSpec(app, name)
    const shared = own === null && app !== root ? declaredSpec(root, name) : null
    const catalog = /^catalog:(.*)$/.exec(own ?? shared ?? '')?.[1]
    if (catalog !== undefined) {
        const named = catalog === '' || catalog === 'default' ? 'catalog' : `${printable(catalog)} catalog`
        return `set ${name} to ${range} in pnpm-workspace.yaml's ${named}, then pnpm install${note}`
    }
    // pnpm refuses an `add` in a workspace's root without -w.
    let target = ' -w'
    if (app !== root && shared === null) {
        const manifest = readJson(path.join(app, 'package.json'))
        // A name that is no package's would be read as a flag or as filter syntax (`-w`, `*`): the directory then.
        const named = typeof manifest.name === 'string' && PACKAGE_NAME.test(manifest.name)
        target = ` --filter ${word(named ? manifest.name : `./${path.relative(root, app)}`)}`
    }
    return `pnpm${target} add ${word(`${name}@${range}`)}${note}`
}

/**
 * The keys of pnpm-workspace.yaml's `overrides` whose package is `name`, comma-separated, or `''`: `name`,
 * `name@<versions>` or either after `<parent>>` (a parent whose version ends in `*` is missed). package.json's
 * `pnpm.overrides` is not read: pnpm 11 ignores it.
 * @param {string} root
 * @param {string} name
 * @returns {string}
 */
function overridesOf(root, name) {
    const file = path.join(root, 'pnpm-workspace.yaml')
    if (!existsSync(file)) return ''
    /** @type {unknown} */
    let overrides
    try {
        overrides = parse(readFileSync(file, 'utf8'))?.overrides
    } catch {
        // Not YAML: no override is named. Doctor's workspace walk reads `packages` with a reader of its own, and may not
        // say so.
        return ''
    }
    // A `>` after a name's character ends a parent; one in a version range (`name@>=1`) follows `@`.
    const escaped = name.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&')
    const key = new RegExp(`(?:^|[\\w.~-]>)${escaped}(?:@|$)`)
    return Object.keys(typeof overrides === 'object' && overrides ? overrides : {})
        .filter((entry) => key.test(entry))
        .join(', ')
}

/**
 * Each peer the app's copy of which is outside the kit's declared range. Below every version the range allows fails.
 * Outside it otherwise (above it, between its parts, or a prerelease whose numbers it holds) is reported, never failed,
 * since a newer release may well work; but pglite above it or between its parts fails. An optional peer the app does not
 * install is not looked at; a copy whose version cannot be read is reported.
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
        // Against the range's lowest version, not `semver.ltr`, which calls a later release's prerelease "less than" a
        // caret range too (`18.5.0-beta.1` against `^18.4.0-beta.17`).
        const lowest = semver.minVersion(range)
        const below = lowest !== null && semver.lt(version, lowest)
        // A prerelease whose numbers the range holds is one the range does not take, not one past its end.
        const inside = !below && semver.satisfies(version, range, { includePrerelease: true })
        const where = below ? 'below' : !inside && semver.gtr(version, range) ? 'above' : 'outside'
        const said = `${name} ${version} is ${where} ${range}, the range @sssb/kit ${kitVersion} declares`
        // From below, to the range's first part (they are listed lowest first); else to the part that holds a prerelease's
        // numbers, else its last.
        const holding = parts.find((part) => semver.satisfies(version, part, { includePrerelease: true }))
        const target = /** @type {string} */ (below ? parts[0] : (holding ?? parts.at(-1)))
        const command = updateCommand(root, app, name, target)
        const to = semver.minVersion(target)
        const moves = semver.major(version) !== to?.major || semver.minor(version) !== to.minor
        const reset =
            name === PGLITE && moves
                ? ', then delete .data/pglite: a world one pglite release wrote is not opened by another'
                : ''
        if (below || (NEVER_ABOVE.has(name) && !inside)) problems.push(`${said}: ${command}${reset}`)
        else reports.push(`${said} (reported, not failed: SSSB has not tested it; to move back: ${command})`)
    }
    // Versions and ranges come out of package.json files.
    return { problems: problems.map(printable), reports: reports.map(printable) }
}
