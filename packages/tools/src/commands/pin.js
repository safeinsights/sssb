// @ts-check
// `sssb pin [--app <dir>]`: raises both of a workspace's pins on SSSB to the installed `@sssb/kit`'s release commit
// (adoption review follow-up 7). An adopter keeps two pins on one commit of SSSB's repository: the reusable workflow's
// `uses: <owner>/<name>/.github/workflows/app-checks.yml@<sha>` in `.github/workflows/*.yml`, and the plugin marketplace's
// `ref` in `.claude/settings.json`. `sssb doctor` reports the pins that are not the commit the kit's stamp
// (`dist/release.json`) names; this command writes them, so an upgrade maintains one version, the npm one.
//
//   - Idempotent: a pin already on the commit is left byte for byte as it was, and the run says so.
//   - It says what it changed, file and line, with the commit it replaced.
//   - It refuses, and writes nothing, when there is no commit to pin to (SSSB's own repository, where the kit is source,
//     or a kit packed by hand without a stamp), or when the workspace's files are not the shape it can edit: no workflow
//     calls SSSB's reusable workflow, a call not yet on the commit is on a line it cannot edit or in a file that is not
//     YAML, `.claude/settings.json` is not JSON or declares no marketplace from SSSB's repository. Every pin is judged
//     before the first file is written.
//   - A `.claude/settings.json` that is missing is not a refusal, as it is not one for doctor: a workspace whose people do
//     not use Claude Code has no plugin and so no second pin. Its workflow pin is raised and the run says so.
//
// What is a pin or a floor is read from the workflow's parsed YAML (workflow-yaml.js), so a line of a script is neither.
// The edit is made on the file's text, so what else is in the file, its formatting included, is untouched. The pin is a
// commit's SHA, never the release's tag, which can be moved (ADR-0014 part 7). Everything printed goes through
// `printable`: names and refs come out of the workspace's files.
//
// It also raises the secret scan's floor (`SSSB_TOOLS_FLOOR`, the lowest `@sssb/tools` the generated `secret-scan` job
// runs `sssb check-gitleaks` from; safeinsights/sssb#1114) to the lower bound of the root `package.json`'s `@sssb/tools`
// range, so a release's new pass of the check binds the workspace's pull requests once it upgrades. Never lowered: a
// floor above the range stays, and the run says the scan refuses that range. Never above the range either, so the step
// does not refuse the range the upgrade just wrote.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { readJson, takeAppDir, UsageError, workspaceApps, workspaceRootOf } from '../app.js'
import { kitDirOf, kitReleaseStampOf, kitVersionOf } from '../kit.js'
import {
    githubRepositoryOf,
    isInRepoKit,
    printable,
    sourceRepository,
    stampedCommit,
    WORKFLOW_USES,
} from './doctor-checks.js'
import { readWorkflowYaml, unboundJobs, yamlProblem } from './workflow-yaml.js'
import {
    nameWord,
    pluginUpdateCommands,
    printsInCommand,
    REFUSED_ADD_NOTE,
    USER_SCOPE_NOTE,
} from './plugin-commands.js'

const SETTINGS = '.claude/settings.json'

/**
 * @typedef {{ file: string, line?: number, what: string, from: string | null, to: string, comment?: true, floor?: true }}
 *   Change one pin: where it is, and the ref it had (null: none) and has; `comment`: only the version in its trailing
 *   comment moved; `floor`: the secret scan's `SSSB_TOOLS_FLOOR`, a version rather than a commit
 * @typedef {{ file: string, text: string }} SourceFile a file of the workspace, by the path shown for it, and its text
 * @typedef {{ file: string, text: string, changes: Change[] }} Edited a file with the pins in it, `text` as it will be
 *   (the text it was, when no pin in it moves)
 */

/**
 * The version in a trailing comment after a workflow pin, in the forms the generator (`# @sssb/create 0.2.0`) and the
 * earlier release notes (`# v0.2.0`) wrote, and `# @sssb/kit 0.2.0`, moved to `version`; any other comment, which is the adopter's, as it was.
 * @param {string} rest what follows the ref on the `uses:` line
 * @param {string} version
 */
function withVersionComment(rest, version) {
    return rest.replace(/^(['"]?\s+#\s*(?:@sssb\/(?:create|kit)\s+|v))\d[\w.+-]*(\s*)$/, `$1${version}$2`)
}

/**
 * The workflow files' pins of `repository`'s reusable workflows, moved to `commit`: each `uses:` as the YAML reads it,
 * rewritten on its line. A call that is not on the commit and that this cannot rewrite, and a file that holds a pin's
 * line and is not YAML, are refusals.
 * @param {SourceFile[]} workflows
 * @param {string} repository `owner/name`, lowercased
 * @param {string} commit
 * @param {string} version the kit's, for a comment that names it
 * @returns {{ edited: Edited[], refusals: string[] }}
 */
function raiseWorkflowPins(workflows, repository, commit, version) {
    /** @type {Edited[]} */
    const edited = []
    /** @type {string[]} */
    const refusals = []
    const pins = (/** @type {string} */ line) => WORKFLOW_USES.exec(line)?.[2]?.toLowerCase() === repository
    for (const { file, text } of workflows) {
        const lines = text.split('\n')
        const read = readWorkflowYaml(text)
        if (read === null) {
            if (lines.some(pins))
                refusals.push(`${file} holds a pin and is not YAML this command can read${yamlProblem(text)}`)
            continue
        }
        /** @type {Change[]} */
        const changes = []
        for (const call of read.calls) {
            if (call.repository !== repository) continue
            const line = /** @type {string} */ (lines[call.line - 1])
            const match = WORKFLOW_USES.exec(line)
            if (match === null || !pins(line) || match[4] !== call.ref) {
                // On the commit already, however it is written: there is nothing to edit, and so nothing to refuse.
                if (call.ref === commit)
                    changes.push({ file, line: call.line, what: call.workflow, from: commit, to: commit })
                else
                    refusals.push(
                        `${file}:${call.line}: the call of ${repository}'s ${call.workflow} is not written as ` +
                            '`uses: <owner>/<name>/<workflow>@<ref>` on one line, which is what this command edits',
                    )
                continue
            }
            const [, prefix = '', , workflow = '', ref = '', rest = ''] = match
            const next = `${prefix}${commit}${withVersionComment(rest, version)}`
            changes.push({
                file,
                line: call.line,
                what: workflow,
                from: ref,
                to: commit,
                ...(ref === commit && next !== line ? { comment: true } : {}),
            })
            lines[call.line - 1] = next
        }
        if (changes.length > 0) edited.push({ file, text: lines.join('\n'), changes })
    }
    return { edited, refusals }
}

/** A `SSSB_TOOLS_FLOOR: x.y.z` line in a workflow's `env`: 1 up to the version, 2 the version, 3 what follows it. */
const FLOOR_LINE = /^(\s*SSSB_TOOLS_FLOOR:[ \t]*['"]?)(\d{1,9}\.\d{1,9}\.\d{1,9})(['"]?[ \t]*(?:#.*)?\r?)$/

/** What the floor is called in the run's output. */
const FLOOR = "SSSB_TOOLS_FLOOR (the secret scan's @sssb/tools floor)"

/**
 * The root `package.json`'s `@sssb/tools` range as the generated secret-scan step reads it (`devDependencies`), or null
 * for none or a manifest that cannot be read.
 * @param {string} root
 * @returns {string | null}
 */
export function toolsSpecOf(root) {
    try {
        const tools = readJson(path.join(root, 'package.json')).devDependencies?.['@sssb/tools']
        return typeof tools === 'string' ? tools : null
    } catch {
        return null
    }
}

/**
 * The lower bound of a registry range (`^x.y.z`, `~x.y.z` or `x.y.z`), or null for any other spec. As the step reads it:
 * each part at most nine digits. Written without leading zeros, as npm reads it.
 * @param {string | null} toolsSpec
 */
export function lowerBoundOf(toolsSpec) {
    const parts = /^[~^]?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(toolsSpec ?? '')
    return parts ? parts.slice(1).map(Number).join('.') : null
}

/**
 * Every line of a workflow that declares the floor, a `SSSB_TOOLS_FLOOR` key of an `env` map in the parsed YAML:
 * `floor` its version when the line is one `sssb pin` can edit, else null (`text` is the line, for a message). None for
 * a file that is not YAML.
 * @param {string} text
 * @returns {{ line: number, floor: string | null, text: string }[]}
 */
export function floorLines(text) {
    const lines = text.split('\n')
    return (readWorkflowYaml(text)?.floorKeys ?? []).map((number) => {
        const line = /** @type {string} */ (lines[number - 1])
        return { line: number, floor: FLOOR_LINE.exec(line)?.[2] ?? null, text: line.trim() }
    })
}

/** What a workflow that runs the check with no floor is told to do, by `sssb pin` and `sssb doctor`. */
export const NO_FLOOR_ADVICE =
    "replace that step with the one in SSSB's 0.40.0 release notes, its env and the script lines that read it (an env " +
    'alone checks nothing), so a pull request cannot run the check from an older @sssb/tools'

/**
 * What `sssb pin` and `sssb doctor` both say of a job that runs the check with no floor to hold it.
 * @param {string} file
 * @param {{ job: string, why: 'none' | 'unread' | 'assigned' }} job
 */
export const unboundJobNote = (file, { job, why }) =>
    `${file} (job ${printable(job)}) runs sssb check-gitleaks ` +
    (why === 'none' ? 'with no SSSB_TOOLS_FLOOR' : 'and no step of it reads SSSB_TOOLS_FLOOR') +
    `: ${NO_FLOOR_ADVICE}`

/**
 * -1, 0 or 1 as `a` is below, at or above `b`, both `x.y.z`.
 * @param {string} a
 * @param {string} b
 */
export function compareVersions(a, b) {
    const [x, y] = [a, b].map((v) => v.split('.').map(Number))
    for (let i = 0; i < 3; i++) if (x?.[i] !== y?.[i]) return (x?.[i] ?? 0) < (y?.[i] ?? 0) ? -1 : 1
    return 0
}

/**
 * The workflows' secret-scan floors raised to the lower bound of `toolsSpec`, the root `package.json`'s `@sssb/tools`
 * range, and never lowered.
 * @param {SourceFile[]} workflows
 * @param {string | null} toolsSpec
 * @returns {{ texts: Map<string, string>, changes: Map<string, Change[]>, notes: string[] }} the text and the changes of
 *   each workflow that holds a floor
 */
export function raiseFloors(workflows, toolsSpec) {
    const bound = lowerBoundOf(toolsSpec)
    /** @type {Map<string, string>} */
    const texts = new Map()
    /** @type {Map<string, Change[]>} */
    const changes = new Map()
    /** @type {string[]} */
    const notes = []
    for (const { file, text } of workflows) {
        /** @type {Change[]} */
        const here = []
        const lines = text.split('\n')
        for (const { line: number, floor, text: written } of floorLines(text)) {
            const where = `${file}:${number}`
            if (floor === null) {
                notes.push(
                    `${where}: a ${FLOOR} line this command cannot edit (\`${printable(written)}\`): write it ` +
                        '`SSSB_TOOLS_FLOOR: x.y.z` on a line of its own, or raise it by hand',
                )
                continue
            }
            if (bound === null) {
                notes.push(
                    `${where}: ${FLOOR} left at ${floor}: package.json's @sssb/tools (${toolsSpec ?? 'none'}) is not a ` +
                        'registry version (^x.y.z, ~x.y.z or x.y.z), so there is nothing to raise it to',
                )
                continue
            }
            const order = compareVersions(bound, floor)
            if (order < 0) {
                notes.push(
                    `${where}: ${FLOOR} left at ${floor}, above package.json's @sssb/tools (${toolsSpec}): a floor is never ` +
                        `lowered, and the secret scan refuses that range until it is ${floor} or later`,
                )
                continue
            }
            // At the bound already, however it is written (`0.040.0` is `0.40.0`): reported as already there, unedited.
            here.push({ file, line: number, what: FLOOR, from: floor, to: order === 0 ? floor : bound, floor: true })
            if (order !== 0)
                lines[number - 1] = /** @type {string} */ (lines[number - 1]).replace(FLOOR_LINE, `$1${bound}$3`)
        }
        if (here.length > 0) {
            texts.set(file, lines.join('\n'))
            changes.set(file, here)
        }
    }
    for (const { file, text } of workflows) {
        if (!text.includes('check-gitleaks') && !text.includes('SSSB_TOOLS_FLOOR')) continue
        const read = readWorkflowYaml(text)
        if (read === null)
            notes.push(`${file}: not YAML this command can read, so ${FLOOR} was not looked for${yamlProblem(text)}`)
        // The jobs doctor calls unfloored; one whose script sets the name is its "not checked", and nothing to replace.
        for (const job of unboundJobs(read?.value)) if (job.why !== 'assigned') notes.push(unboundJobNote(file, job))
    }
    return { texts, changes, notes }
}

/**
 * @typedef {{ kind: 'object', start: number, end: number, props: { key: string, keyStart: number, node: Node }[] }
 *   | { kind: 'array', start: number, end: number }
 *   | { kind: 'string', start: number, end: number, value: string }
 *   | { kind: 'other', start: number, end: number }} Node a JSON value and where its text sits
 */

/**
 * Where each value of a JSON text sits (the offsets of its first and one past its last character), so a value can be
 * replaced without printing the whole file again. The text has already been through `JSON.parse`, so it is valid.
 * @param {string} text
 * @returns {Node}
 */
function locate(text) {
    let i = 0
    const space = () => {
        while (i < text.length && /\s/.test(text.charAt(i))) i++
    }
    /** @returns {Node & { kind: 'string' }} */
    const string = () => {
        const start = i
        for (i++; text.charAt(i) !== '"'; i++) if (text.charAt(i) === '\\') i++
        i++
        return { kind: 'string', start, end: i, value: JSON.parse(text.slice(start, i)) }
    }
    /** @returns {Node} */
    const value = () => {
        space()
        const start = i
        const first = text.charAt(i)
        if (first === '{') {
            /** @type {(Node & { kind: 'object' })['props']} */
            const props = []
            i++
            space()
            while (text.charAt(i) !== '}') {
                space()
                const key = string()
                space()
                i++ // the colon
                props.push({ key: key.value, keyStart: key.start, node: value() })
                space()
                if (text.charAt(i) === ',') i++
                space()
            }
            i++
            return { kind: 'object', start, end: i, props }
        }
        if (first === '[') {
            i++
            space()
            while (text.charAt(i) !== ']') {
                value()
                space()
                if (text.charAt(i) === ',') i++
                space()
            }
            i++
            return { kind: 'array', start, end: i }
        }
        if (first === '"') return string()
        while (i < text.length && !/[\s,\]}]/.test(text.charAt(i))) i++
        return { kind: 'other', start, end: i }
    }
    return value()
}

/**
 * The property of an object node named `key`; of several, the last, which is the one `JSON.parse` keeps, and so the one
 * Claude Code and `sssb doctor` read.
 * @param {(Node & { kind: 'object' })['props']} props
 * @param {string} key
 */
const lastProp = (props, key) => props.findLast((prop) => prop.key === key)

/**
 * The marketplaces `.claude/settings.json` declares from `repository`, their `ref` moved to `commit`: replaced where
 * there is one, added to the `source` where there is none (a marketplace that follows the default branch).
 * @param {SourceFile} settings
 * @param {string} repository `owner/name`, lowercased
 * @param {string} commit
 * @returns {{ edited: Edited | null, refusal: string | null }}
 */
function raiseMarketplacePins({ file, text }, repository, commit) {
    try {
        JSON.parse(text)
    } catch (error) {
        return {
            edited: null,
            refusal: `${file} is not JSON this command can read (${error instanceof Error ? error.message : error})`,
        }
    }
    const root = locate(text)
    const marketplaces = root.kind === 'object' ? lastProp(root.props, 'extraKnownMarketplaces') : null
    /** @type {{ start: number, end: number, insert: string }[]} */
    const edits = []
    /** @type {Change[]} */
    const changes = []
    if (marketplaces?.node.kind === 'object') {
        for (const { key: name, node: entry } of marketplaces.node.props) {
            const source = entry.kind === 'object' ? lastProp(entry.props, 'source')?.node : null
            if (source?.kind !== 'object') continue
            const valueOf = (/** @type {string} */ key) => {
                const node = lastProp(source.props, key)?.node
                return node?.kind === 'string' ? node.value : undefined
            }
            if (
                sourceRepository({ source: valueOf('source'), repo: valueOf('repo'), url: valueOf('url') }) !==
                repository
            )
                continue
            const what = `marketplace ${name}`
            const ref = lastProp(source.props, 'ref')
            if (ref === undefined) {
                const last = source.props.at(-1)
                const first = source.props[0]
                if (last === undefined || first === undefined) continue
                const lineStart = text.lastIndexOf('\n', first.keyStart) + 1
                const indent = text.slice(lineStart, first.keyStart)
                const multiline = text.slice(source.start, first.keyStart).includes('\n') && /^\s*$/.test(indent)
                edits.push({
                    start: last.node.end,
                    end: last.node.end,
                    insert: multiline
                        ? `,${text.includes('\r\n') ? '\r\n' : '\n'}${indent}"ref": ${JSON.stringify(commit)}`
                        : `, "ref": ${JSON.stringify(commit)}`,
                })
                changes.push({ file, what, from: null, to: commit })
            } else if (ref.node.kind !== 'string') {
                return { edited: null, refusal: `${file} (${what}): its \`ref\` is not a string, so it is not a pin` }
            } else {
                if (ref.node.value !== commit)
                    edits.push({ start: ref.node.start, end: ref.node.end, insert: JSON.stringify(commit) })
                changes.push({ file, what, from: ref.node.value, to: commit })
            }
        }
    }
    if (changes.length === 0)
        return {
            edited: null,
            refusal: `${file} declares no marketplace from ${repository}: there is no plugin pin to raise`,
        }
    let next = text
    for (const { start, end, insert } of edits.sort((a, b) => b.start - a.start))
        next = next.slice(0, start) + insert + next.slice(end)
    return { edited: { file, text: next, changes }, refusal: null }
}

/**
 * Every pin of `repository` in the workspace's files, raised to `commit`; or what stops it. Pure: it reads nothing and
 * writes nothing.
 * @param {{
 *   commit: string,
 *   version: string,
 *   repository: string,
 *   workflows: SourceFile[],
 *   settings: SourceFile | null,
 *   toolsSpec?: string | null,
 * }} input `version`: the installed kit's, which a workflow pin's comment may name; `settings`: null when the workspace
 *   has no `.claude/settings.json`; `toolsSpec`: the root `package.json`'s `@sssb/tools` range, which the secret scan's
 *   floor is raised to (left out: no floor is read)
 * @returns {{ files: Edited[], refusals: string[], notes: string[] }} `files`: each file that holds a pin, `text` as it
 *   will be; nothing is to be written when `refusals` is not empty
 */
export function planPins({ commit, version, repository, workflows, settings, toolsSpec }) {
    /** @type {string[]} */
    const refusals = []
    const floors =
        toolsSpec === undefined
            ? { texts: new Map(), changes: new Map(), notes: [] }
            : raiseFloors(workflows, toolsSpec)
    /** @type {string[]} */
    const notes = [...floors.notes]
    const { edited: pinned, refusals: unedited } = raiseWorkflowPins(
        workflows.map(({ file, text }) => ({ file, text: floors.texts.get(file) ?? text })),
        repository,
        commit,
        version,
    )
    refusals.push(...unedited)
    /** @type {Edited[]} */
    const files = workflows.flatMap(({ file }) => {
        const pins = pinned.find((edited) => edited.file === file)
        const floor = floors.changes.get(file) ?? []
        if (!pins && floor.length === 0) return []
        return [{ file, text: pins?.text ?? floors.texts.get(file), changes: [...floor, ...(pins?.changes ?? [])] }]
    })
    if (pinned.length === 0 && unedited.length === 0)
        refusals.push(
            `no workflow under .github/workflows calls a reusable workflow of ${repository}, so there is no workflow pin to raise`,
        )
    if (settings === null)
        notes.push(
            `no ${SETTINGS}: no plugin marketplace pin to raise (a workspace whose people do not use Claude Code has none)`,
        )
    else {
        const { edited, refusal } = raiseMarketplacePins(settings, repository, commit)
        if (refusal !== null) refusals.push(refusal)
        if (edited !== null) files.push(edited)
    }
    return { files, refusals, notes }
}

/**
 * The app whose kit's stamp is read, as `sssb guide` chooses it: `--app <dir>`; else the working directory when it
 * resolves `@sssb/kit`; else, at a workspace root that takes no framework (a generated workspace's), the first of the
 * workspace's apps that resolves one (`guide` and `doctor` take its first app, resolving or not).
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {string}
 */
function pinApp(args, cwd = process.cwd()) {
    if (args.includes('--app')) return takeAppDir(args, cwd)
    const here = path.resolve(cwd)
    const resolves = (/** @type {string} */ dir) => {
        try {
            kitDirOf(dir)
            return true
        } catch {
            return false
        }
    }
    const isRoot = existsSync(path.join(here, 'pnpm-workspace.yaml')) && existsSync(path.join(here, 'package.json'))
    if (isRoot && !resolves(here)) {
        const app = workspaceApps(here)
            .map((dir) => path.resolve(here, dir))
            .find(resolves)
        if (app === undefined) {
            throw new UsageError(
                `sssb pin: ${here} is a workspace root that takes no @sssb/kit, and none of its apps (\`sssb.apps\` in its ` +
                    'package.json, or apps/<name>) resolves one: pass --app <dir>',
            )
        }
        return app
    }
    // Anything else: the app is the working directory, and kitDirOf's refusal says to name one with --app.
    return takeAppDir(args, cwd)
}

/**
 * What each person runs once the marketplace's pin has moved: their install stays where it was until they do
 * (safeinsights/sssb#1278).
 * @param {string} settings `.claude/settings.json`, with the pins raised
 * @param {string[]} marketplaces the names the pins were raised in
 * @param {string} repository `owner/name`, lowercased
 * @param {string} commit
 * @returns {string[]}
 */
function pluginAdvice(settings, marketplaces, repository, commit) {
    const parsed = JSON.parse(settings)
    const enabled = Object.entries(parsed.enabledPlugins ?? {})
        .filter(([, on]) => on === true || (Array.isArray(on) && on.length > 0))
        .map(([key]) => key)
    const commands = marketplaces.flatMap((marketplace) => {
        // The settings as parsed keep the last of a name written twice, which may not be the one whose pin was raised.
        const source = parsed.extraKnownMarketplaces?.[marketplace]?.source
        if (sourceRepository(source) !== repository) return []
        const own = enabled.filter((key) => key.endsWith(`@${marketplace}`))
        const plugins = own.length > 0 ? own : [`<plugin>@${marketplace}`]
        const [add = '', ...updates] = pluginUpdateCommands({ source, ref: commit, marketplace, plugins })
        // A url that is not printed leaves its `add` to the person, and the updates carry none.
        return printsInCommand(source, repository)
            ? [add, ...updates]
            : [`(\`claude plugin marketplace add\` the ${nameWord(marketplace)} marketplace at ${commit})`, ...updates]
    })
    if (commands.length === 0) return []
    return [
        'Then each person updates their installed plugin, from this workspace, and restarts Claude Code:',
        ...commands.map((command) => `  ${command}`),
        '`claude plugin marketplace add` moves the marketplace to that commit: without it the update can answer that the ' +
            'old one is already the latest. End each `plugin update` with the scope `claude plugin list` shows for the ' +
            `install, such as \`--scope user\` (${USER_SCOPE_NOTE}). ${REFUSED_ADD_NOTE}. \`pnpm exec sssb doctor\` ` +
            'says if a plugin is still behind.',
    ]
}

/** @param {string} file */
const readIfThere = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null)

/**
 * The workspace root's `.github/workflows/*.{yml,yaml}`, sorted, with their text (as doctor reads them).
 * @param {string} root
 * @returns {SourceFile[]}
 */
function workflowFiles(root) {
    const dir = path.join(root, '.github', 'workflows')
    if (!existsSync(dir)) return []
    return readdirSync(dir)
        .filter((name) => /\.ya?ml$/.test(name))
        .sort()
        .map((name) => ({
            file: `.github/workflows/${name}`,
            text: /** @type {string} */ (readIfThere(path.join(dir, name))),
        }))
}

/** @param {string[]} args */
export async function run(args) {
    const appDir = realpathSync(pinApp(args))
    if (args.length > 0) throw new UsageError(`sssb pin: unknown argument ${args[0]} (usage: pin [--app <dir>])`)
    const root = realpathSync(workspaceRootOf(appDir))
    const kitDir = kitDirOf(appDir)
    const version = kitVersionOf(appDir)
    const kit = `@sssb/kit ${version}`
    const stamp = kitReleaseStampOf(appDir)

    if (isInRepoKit(kitDir, root)) {
        throw new UsageError(
            `sssb pin: ${kit} here is this workspace's own source, which carries no release stamp (dist/release.json), so ` +
                'there is no release commit to pin SSSB to. Nothing was changed',
        )
    }
    const commit = stampedCommit(stamp)
    if (commit === null) {
        throw new UsageError(
            `sssb pin: ${kit} ` +
                (stamp === null
                    ? 'carries no release stamp (dist/release.json): it was packed by hand, or by a release from before the stamp'
                    : 'has a release stamp (dist/release.json) that names no commit') +
                ', so there is no release commit to pin SSSB to. Nothing was changed',
        )
    }
    const repository = githubRepositoryOf(readJson(path.join(kitDir, 'package.json')).repository)
    if (repository === null) {
        throw new UsageError(
            `sssb pin: ${kit}'s package.json names no GitHub repository, so this cannot tell which pins are SSSB's. Nothing was changed`,
        )
    }

    const settingsText = readIfThere(path.join(root, ...SETTINGS.split('/')))
    const workflows = workflowFiles(root)
    const plan = planPins({
        commit,
        version,
        repository,
        workflows,
        settings: settingsText === null ? null : { file: SETTINGS, text: settingsText },
        toolsSpec: toolsSpecOf(root),
    })
    if (plan.refusals.length > 0) {
        throw new UsageError(
            [
                `sssb pin: not raising any pin, because the workspace's files are not what this command edits (${kit}, release commit ${commit}):`,
                ...plan.refusals.map((refusal) => `  ${printable(refusal)}`),
                "Nothing was changed. Edit the pins by hand, as the release notes say, and raise the secret scan's " +
                    "SSSB_TOOLS_FLOOR to the lower bound of package.json's @sssb/tools range, or put the files back in " +
                    'the shape `sssb doctor` reads, then run this again',
            ].join('\n'),
        )
    }

    const say = (/** @type {string} */ line) => console.log(printable(line))
    say(`sssb pin: ${kit}, release commit ${commit}`)
    const before = new Map(
        [...workflows, ...(settingsText === null ? [] : [{ file: SETTINGS, text: settingsText }])].map((f) => [
            f.file,
            f.text,
        ]),
    )
    let moved = 0
    /** @type {string | null} */
    let floorRaised = null
    /** @type {string[]} */
    const marketplaces = []
    for (const { file, text, changes } of plan.files) {
        const changed = text !== before.get(file)
        for (const change of changes) {
            const where = `${file}${change.line === undefined ? '' : `:${change.line}`} (${change.what})`
            const was = change.from === null ? 'no ref' : change.from
            if (change.floor) {
                if (change.from === change.to) say(`  ${where}: already ${change.to}`)
                else {
                    say(`  ${where}: ${was} -> ${change.to}`)
                    floorRaised = change.to
                }
            } else if (change.comment) {
                say(`  ${where}: already ${change.to}; the version in its comment is now ${version}`)
                moved++
            } else if (change.from === change.to) say(`  ${where}: already ${change.to}`)
            else {
                say(`  ${where}: ${was} -> ${change.to}`)
                moved++
            }
            if (change.what.startsWith('marketplace ')) marketplaces.push(change.what.slice('marketplace '.length))
        }
        if (changed) writeFileSync(path.join(root, ...file.split('/')), text)
    }
    for (const note of plan.notes) say(`  ${note}`)
    if (floorRaised !== null)
        say(
            `Raised the secret scan's floor to @sssb/tools ${floorRaised}: a pull request that lowers the range below it ` +
                'fails secret-scan.',
        )
    if (moved === 0)
        say(
            floorRaised === null
                ? 'Every pin was already the release commit: nothing changed.'
                : 'Every pin was already the release commit. Review the diff, then commit it with the package versions.',
        )
    else {
        say(`Raised ${moved} pin(s) to ${commit}. Review the diff, then commit it with the package versions.`)
        const raised = plan.files.find(({ file }) => file === SETTINGS)
        if (raised !== undefined && marketplaces.length > 0)
            for (const line of pluginAdvice(raised.text, [...new Set(marketplaces)], repository, commit)) say(line)
    }
    return 0
}
