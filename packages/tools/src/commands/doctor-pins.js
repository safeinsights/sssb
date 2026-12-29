// @ts-check
// `sssb doctor`'s report on the workspace's pins of SSSB. Apart from doctor-checks.js because it reads a workflow's YAML
// (workflow-yaml.js, so the `yaml` package), and commands that run with nothing installed load doctor-checks.js:
// pack-and-consume runs `sssb add-app` from the packed tarball before the workspace's install.
import { COMMIT, printable, sourceRepository, stampedCommit, WORKFLOW_USES } from './doctor-checks.js'
import { readWorkflowYaml, yamlProblem } from './workflow-yaml.js'

/**
 * @typedef {{ where: string, ref: string | null }} Pin a place the workspace pins SSSB, and the ref it pins (null: none,
 *   so it follows the default branch)
 */

/**
 * Every call of a reusable workflow of `repository` in the workspace's workflow files, a `uses:` as the YAML reads it,
 * the owner and name compared as GitHub compares them, without case. `unread`: a file that is not YAML and holds a
 * pin's line.
 * @param {string} repository `owner/name`, lowercased
 * @param {{ file: string, text: string }[]} workflows
 * @returns {{ pins: Pin[], unread: string[] }}
 */
function workflowPins(repository, workflows) {
    /** @type {Pin[]} */
    const pins = []
    /** @type {string[]} */
    const unread = []
    for (const { file, text } of workflows) {
        const read = readWorkflowYaml(text)
        if (read === null) {
            if (text.split('\n').some((line) => WORKFLOW_USES.exec(line)?.[2]?.toLowerCase() === repository))
                unread.push(`${file} is not YAML doctor can read, so its pin was not checked${yamlProblem(text)}`)
            continue
        }
        for (const call of read.calls)
            if (call.repository === repository) pins.push({ where: `${file} (${call.workflow})`, ref: call.ref })
    }
    return { pins, unread }
}

/**
 * Every marketplace `.claude/settings.json` declares from `repository` (`extraKnownMarketplaces.<name>.source`, a
 * `github` source naming it as `repo`, or a `git` one whose `url` is it), with its `ref`; and, when there is one, a
 * line when no plugin is enabled from any of them. A pinned marketplace loads nothing by itself: only
 * `enabledPlugins["<plugin>@<marketplace>"]: true` (or a non-empty array of version constraints) loads a plugin from
 * it. The kit does not know the plugin's name,
 * and needs not: SSSB's marketplace lists only SSSB's plugins, so any plugin enabled from it is one of them, while
 * `sssb@<another marketplace>` is a copy from elsewhere (a local checkout's, say), not the pinned one.
 * @param {string} repository `owner/name`, lowercased
 * @param {string} file the settings file, as shown
 * @param {string} text its contents
 * @returns {{ pins: Pin[], error: string | null, unused: string | null }}
 */
function marketplacePins(repository, file, text) {
    let settings
    try {
        settings = JSON.parse(text)
    } catch (error) {
        return {
            pins: [],
            error: `${file} is not JSON doctor can read (${error instanceof Error ? error.message : error})`,
            unused: null,
        }
    }
    /** @type {Pin[]} */
    const pins = []
    /** @type {string[]} */
    const names = []
    const marketplaces = settings?.extraKnownMarketplaces
    for (const [name, entry] of Object.entries(typeof marketplaces === 'object' && marketplaces ? marketplaces : {})) {
        const source = entry?.source
        if (sourceRepository(source) === repository) {
            names.push(name)
            pins.push({
                where: `${file} (marketplace ${name})`,
                ref: typeof source.ref === 'string' ? source.ref : null,
            })
        }
    }
    const plugins = settings?.enabledPlugins
    const entries = Object.entries(typeof plugins === 'object' && plugins ? plugins : {})
    const fromSssb = (/** @type {string} */ key) => names.includes(key.slice(key.lastIndexOf('@') + 1))
    // Claude Code takes `true`, or a non-empty array of version constraints, as enabled.
    const isOn = (/** @type {unknown} */ on) => on === true || (Array.isArray(on) && on.length > 0)
    if (names.length === 0 || entries.some(([key, on]) => isOn(on) && fromSssb(key)))
        return { pins, error: null, unused: null }
    const enabled = entries.filter(([, on]) => isOn(on)).map(([key]) => key)
    const off = entries
        .filter(([key, on]) => !isOn(on) && fromSssb(key))
        .map(([key, on]) => `${key}: ${JSON.stringify(on)}`)
    return {
        pins,
        error: null,
        unused:
            `${file} enables no plugin from marketplace ${names.join(', ')}, so the pin loads nothing: its enabledPlugins ` +
            `enable ${enabled.length > 0 ? enabled.join(', ') : 'none'}${off.length > 0 ? ` (and set ${off.join(', ')})` : ''}`,
    }
}

/**
 * THE WORKFLOW AND PLUGIN PINS (ADR-0014 part 5): the commits the workspace pins SSSB's reusable workflow at and the
 * plugin's marketplace at, against the release commit the installed `@sssb/kit` stamps into its package
 * (`dist/release.json`). Never a failure: the pins are in the workspace's own files, not installed code, and CI and
 * people not using Claude Code have no plugin. `ok` only when the kit has a stamp, the workspace has both pins, and
 * every one is that commit, with a plugin enabled from the pinned marketplace (`enabledPlugins`); otherwise a report
 * naming what is missing, which pin differs (with both commits), or which plugins are enabled instead.
 * @param {{
 *   inRepo: boolean,
 *   version: string,
 *   stamp: string | null,
 *   repository: string | null,
 *   workflows: { file: string, text: string }[],
 *   settings: { file: string, text: string } | null,
 * }} input `stamp`: the text of the kit's dist/release.json, null when it has none; `repository`: the `owner/name` the
 *   kit's package.json names (githubRepositoryOf); `settings`: `.claude/settings.json`, null when the workspace has none
 * @returns {{ status: 'ok' | 'report', title: string, lines: string[] }}
 */
export function pinReport({ inRepo, version, stamp, repository, workflows, settings }) {
    const label = 'workflow and plugin pins'
    if (inRepo)
        return {
            status: 'report',
            title:
                `${label}: not checked: in-repo, @sssb/kit is this workspace's own source, which carries no release ` +
                'stamp (the commit a packed kit names in dist/release.json), so there is no release commit to compare ' +
                'pins with',
            lines: [],
        }
    if (repository === null)
        return {
            status: 'report',
            title: `${label}: not checked: @sssb/kit ${version}'s package.json names no GitHub repository, so doctor cannot tell which pins are SSSB's`,
            lines: [],
        }
    /** @type {string[]} */
    const lines = []
    const { pins: workflowFound, unread } = workflowPins(repository, workflows)
    lines.push(...unread)
    if (workflowFound.length === 0 && unread.length === 0)
        lines.push(`no workflow under .github/workflows calls a reusable workflow of ${repository}: no workflow pin`)
    /** @type {Pin[]} */
    let marketplaceFound = []
    /** @type {string | null} */
    let unused = null
    if (settings === null)
        lines.push(
            'no .claude/settings.json: no plugin marketplace pin (a workspace whose people do not use Claude Code has no plugin)',
        )
    else {
        const read = marketplacePins(repository, settings.file, settings.text)
        marketplaceFound = read.pins
        if (read.error !== null) lines.push(read.error)
        else if (read.pins.length === 0)
            lines.push(`${settings.file} declares no marketplace from ${repository}: no plugin marketplace pin`)
        unused = read.unused
    }
    const found = [...workflowFound, ...marketplaceFound]

    const commit = stampedCommit(stamp)
    if (commit === null)
        return {
            status: 'report',
            title:
                `${label}: not checked: @sssb/kit ${version} ` +
                (stamp === null
                    ? 'carries no release stamp (dist/release.json): it was packed by a release from before the stamp, or not by its own prepack'
                    : 'has a release stamp (dist/release.json) that names no commit') +
                ', so there is no release commit to compare the pins with',
            lines: [
                ...found.map((pin) => `${pin.where} pins ${pin.ref ?? 'no ref'}`),
                ...lines,
                ...(unused === null ? [] : [unused]),
            ].map(printable),
        }

    const differing = found.filter((pin) => pin.ref !== commit)
    for (const pin of differing)
        lines.push(
            pin.ref === null
                ? `${pin.where} pins no ref, so it follows ${repository}'s default branch, not @sssb/kit's release commit ${commit}`
                : `${pin.where} pins ${pin.ref}${COMMIT.test(pin.ref) ? '' : ' (a branch or tag, not a commit)'}, not @sssb/kit's release commit ${commit}`,
        )
    const pinProblems = lines.length
    if (unused !== null) lines.push(unused)
    if (lines.length === 0)
        return {
            status: 'ok',
            title: `${label}: the reusable workflow and the plugin marketplace pin @sssb/kit ${version}'s release commit ${commit}`,
            lines: found.map((pin) => printable(pin.where)),
        }
    return {
        status: 'report',
        title:
            `${label}: ` +
            (pinProblems === 0
                ? `the pins are @sssb/kit ${version}'s release commit ${commit}, but no plugin is enabled from the ` +
                  "pinned marketplace (reported, not failed: enable it in this workspace's .claude/settings.json)"
                : (differing.length > 0
                      ? `${differing.length} pin(s) differ from @sssb/kit ${version}'s release commit ${commit}`
                      : `not every pin is there to compare with @sssb/kit ${version}'s release commit ${commit}`) +
                  " (reported, not failed: the pins are in this workspace's own files; `pnpm exec sssb pin` raises both to the release commit)"),
        lines: lines.map(printable),
    }
}
