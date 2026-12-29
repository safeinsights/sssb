// @ts-check
// THE COMMANDS THAT BRING AN INSTALLED PLUGIN TO THE COMMIT THE WORKSPACE PINS, in one place for `sssb pin` and
// `sssb doctor` (safeinsights/sssb#1200, #1278). The release notes (`scripts/release-notes.mjs`, which runs with no
// node_modules), the adopter reference and `/sssb:upgrade` carry the same lines, held equal by a test.
import { printable } from './doctor-checks.js'

/** What is said of a user-scope install wherever these commands are given. */
export const USER_SCOPE_NOTE = 'a user-scope install is one copy for every workspace on this machine'

/** What is said of the `add` that Claude Code refuses, wherever these commands are given. */
export const REFUSED_ADD_NOTE =
    'Where `claude plugin marketplace add` is refused, your user or managed settings declare that marketplace ' +
    'differently: change that entry, then run it again'

/** One POSIX shell word, for a command someone copies. */
const shellWord = (/** @type {string} */ value) => `'${printable(value).replaceAll("'", "'\\''")}'`

/** A plugin's or a marketplace's name in a command: as it is, unless a shell would read more into it. */
export const nameWord = (/** @type {string} */ name) => (/^[\w.@-]+$/.test(name) ? name : shellWord(name))

/**
 * Whether a printed command may carry a marketplace's `source`: a `github` one, or a `git` one whose whole url is
 * SSSB's repository at github.com with no user info but ssh's `git@`. `sourceRepository` takes a url that carries a token.
 * @param {any} source a source `sourceRepository` takes for `repository`
 * @param {string} repository `owner/name`, lowercased
 */
export function printsInCommand(source, repository) {
    if (source.source !== 'git') return true
    const url = /^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[/:]([^/\s:@?#]+\/[^/\s:@?#]+?)(?:\.git)?\/?$/i
    return url.exec(source.url)?.[1]?.toLowerCase() === repository
}

/**
 * What moves this machine's marketplace to the pinned commit. It goes ahead of a first `plugin install` too, which
 * takes the commit Claude Code already holds the marketplace at, another workspace's say (safeinsights/sssb#1292;
 * observed with 2.1.354).
 * @param {any} source the settings' `source` of the marketplace
 * @param {string} ref the pinned commit
 */
export const marketplaceAddCommand = (source, ref) =>
    `claude plugin marketplace add ${shellWord(`${source.source === 'github' ? source.repo : source.url}#${ref}`)} --scope project`

/**
 * The commands, in order. The marketplace is added at the new commit first: while Claude Code still holds it at the old
 * one, `update` leaves the plugin where it was and answers "already at the latest version" (observed with 2.1.354).
 * @param {{ source: any, ref: string, marketplace: string, plugins: string[], scope?: unknown }} input `source`: the
 *   settings' `source` of the marketplace; `ref`: the pinned commit; `plugins`: each `plugin@marketplace` to update;
 *   `scope`: the install's (anything else: `project`, which every workspace asks for)
 * @returns {string[]}
 */
export function pluginUpdateCommands({ source, ref, marketplace, plugins, scope }) {
    const at = ['user', 'project', 'local', 'managed'].find((known) => known === scope) ?? 'project'
    return [
        marketplaceAddCommand(source, ref),
        `claude plugin marketplace update ${nameWord(marketplace)}`,
        ...plugins.map((key) => `claude plugin update ${nameWord(key)} --scope ${at}`),
    ]
}
