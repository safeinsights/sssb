// @ts-check
// What `sssb pin` and `sssb doctor` take out of a workflow file, read from its PARSED YAML and never line by line
// (safeinsights/sssb#1326): a `uses:` or a floor written inside a script's heredoc is text, not a pin. One reader for
// both commands, so they cannot disagree about which jobs call SSSB or run the secret scan with no floor (#1288).
import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml'

/**
 * A call of a reusable workflow: 1 `owner/name`, 2 the workflow's path, 3 everything after the `@`. A ref with something
 * after it (a comment without its `#`) is a call all the same, which `sssb pin` then says it cannot edit.
 */
const CALL = /^([\w.-]+\/[\w.-]+)\/(\.github\/workflows\/[^@\s]+)@([\s\S]+)$/

/**
 * @typedef {{ line: number, repository: string, workflow: string, ref: string }} Call a `uses:` of a reusable workflow,
 *   a job's (or a step's, which GitHub refuses): the line its value starts on, `repository` lowercased
 * @typedef {{ value: unknown, floorKeys: number[], calls: Call[] }} Workflow `value`: the file as plain data;
 *   `floorKeys`: the lines of each `SSSB_TOOLS_FLOOR` key of an `env` map of the workflow, a job, its container or a step
 */

/**
 * The text's YAML document and its plain data, or why it is not YAML this can read: the first line of the parser's
 * first error, which names the line and column where the parser does (safeinsights/sssb#1362).
 * @param {string} text
 */
function readDocument(text) {
    const lineCounter = new LineCounter()
    const doc = parseDocument(text, { lineCounter })
    const firstLine = (/** @type {unknown} */ error) =>
        (error instanceof Error ? error.message : String(error)).split('\n')[0]?.replace(/:$/, '') ?? ''
    const [first] = doc.errors
    if (first) return { error: firstLine(first) }
    try {
        return { doc, lineCounter, value: /** @type {unknown} */ (doc.toJS()) }
    } catch (error) {
        return { error: firstLine(error) }
    }
}

/**
 * Why `readWorkflowYaml` answers null for `text`, as `: <reason>` to end a sentence with, or `''`. It may quote the
 * file, so print it through `printable`.
 * @param {string} text
 */
export function yamlProblem(text) {
    const { error } = readDocument(text)
    return error ? `: ${error}` : ''
}

/**
 * The workflow, or null for a text that is not YAML this can read (`yamlProblem` says why).
 * @param {string} text
 * @returns {Workflow | null}
 */
export function readWorkflowYaml(text) {
    const { doc, lineCounter, value } = readDocument(text)
    if (!doc || !lineCounter) return null
    const resolved = (/** @type {unknown} */ node) => (isAlias(node) ? node.resolve(doc) : node)
    const get = (/** @type {unknown} */ map, /** @type {string} */ key) =>
        isMap(map) ? resolved(map.get(key, true)) : undefined
    const lineOf = (/** @type {unknown} */ node) => {
        const start = /** @type {{ range?: [number, number, number] | null }} */ (node).range?.[0]
        return start === undefined ? null : lineCounter.linePos(start).line
    }

    const envs = [get(doc.contents, 'env')]
    /** @type {Map<number, Call>} by line: a job or a `uses:` that is an alias of another is one call to edit */
    const calls = new Map()
    const call = (/** @type {unknown} */ holder) => {
        const uses = get(holder, 'uses')
        const match = isScalar(uses) && typeof uses.value === 'string' ? CALL.exec(uses.value) : null
        const line = match === null ? null : lineOf(uses)
        if (match === null || line === null) return
        calls.set(line, {
            line,
            repository: /** @type {string} */ (match[1]).toLowerCase(),
            workflow: /** @type {string} */ (match[2]),
            ref: /** @type {string} */ (match[3]),
        })
    }
    const jobs = get(doc.contents, 'jobs')
    for (const pair of isMap(jobs) ? jobs.items : []) {
        const job = resolved(pair.value)
        envs.push(get(job, 'env'), get(get(job, 'container'), 'env'))
        call(job)
        const steps = get(job, 'steps')
        for (const item of isSeq(steps) ? steps.items : []) {
            const step = resolved(item)
            envs.push(get(step, 'env'))
            call(step)
        }
    }
    /** @type {Set<number>} */
    const floorKeys = new Set()
    for (const env of envs) {
        for (const pair of isMap(env) ? env.items : []) {
            if (!isScalar(pair.key) || pair.key.value !== 'SSSB_TOOLS_FLOOR') continue
            const line = lineOf(pair.key)
            if (line !== null) floorKeys.add(line)
        }
    }
    return { value, floorKeys: [...floorKeys].sort((a, b) => a - b), calls: [...calls.values()] }
}

/**
 * The floor in a script: named at all, taken for a read of it (a shell's `$…`, a workflow expression, a program's
 * environment), unless the line assigns it (`=`, through `$GITHUB_ENV` included, or `${…:=…}`), after which nothing
 * here can say what the script compares with.
 */
const NAMES_FLOOR = /(?<!\w)SSSB_TOOLS_FLOOR(?!\w)/
const ASSIGNS_FLOOR = /(?<![$\w.{])SSSB_TOOLS_FLOOR=(?!=)|\$\{SSSB_TOOLS_FLOOR:?=/

/**
 * A shell line with its comment left out: from a `#` that starts a word outside quotes. Quotes are followed within the
 * line alone, so in a string or a heredoc that spans lines a `#` can be taken for a comment, or a comment for none.
 */
function withoutComment(/** @type {string} */ line) {
    let quote = ''
    for (let i = 0; i < line.length; i++) {
        const c = line.charAt(i)
        if (c === '\\' && quote !== "'") i++
        else if (quote !== '') quote = c === quote ? '' : quote
        else if (c === '"' || c === "'") quote = c
        else if (c === '#' && (i === 0 || /[\s;&|()]/.test(line.charAt(i - 1)))) return line.slice(0, i)
    }
    return line
}

/** A script's lines, their comments left out. */
const scriptLines = (/** @type {unknown} */ run) => (typeof run === 'string' ? run.split('\n').map(withoutComment) : [])

/**
 * Whether a script runs the check's scan: a command that names `check-gitleaks` as a word (a script file of that name
 * may run anything) without `--no-scan`, which judges the config's shape alone.
 */
const runsCheck = (/** @type {unknown} */ run) =>
    scriptLines(run)
        .join('\n')
        .replace(/\\\n/g, ' ')
        .split(/\n|&&|\|\||[;|]/)
        .some((command) => /(?<![\w./-])check-gitleaks(?![\w./-])/.test(command) && !command.includes('--no-scan'))

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** @param {unknown} env */
const setsFloor = (env) => isRecord(env) && 'SSSB_TOOLS_FLOOR' in env

/**
 * @typedef {{ job: string, why: 'none' | 'unread' | 'assigned' }} UnboundJob `none`: no `env` of the job's holds a
 *   floor; `unread`: one does and no step's script reads it, which checks nothing; `assigned`: a script sets the name,
 *   and neither command runs scripts
 */

/**
 * The jobs of a workflow that run the check and that no floor is seen to bind.
 * @param {unknown} workflow the file as plain data (`Workflow.value`)
 * @returns {UnboundJob[]}
 */
export function unboundJobs(workflow) {
    if (!isRecord(workflow) || !isRecord(workflow['jobs'])) return []
    const everywhere = setsFloor(workflow['env'])
    /** @returns {UnboundJob[]} */
    const judge = (/** @type {[string, unknown]} */ [id, job]) => {
        if (!isRecord(job)) return []
        const steps = (Array.isArray(job['steps']) ? job['steps'] : []).filter(isRecord)
        if (!steps.some((step) => runsCheck(step['run']))) return []
        const container = isRecord(job['container']) ? job['container']['env'] : undefined
        const inJob = everywhere || setsFloor(job['env']) || setsFloor(container)
        const bound = steps.some(
            (step) =>
                (inJob || setsFloor(step['env'])) && scriptLines(step['run']).some((line) => NAMES_FLOOR.test(line)),
        )
        if (steps.some((step) => scriptLines(step['run']).some((line) => ASSIGNS_FLOOR.test(line))))
            return [{ job: id, why: 'assigned' }]
        if (bound) return []
        const declared = inJob || steps.some((step) => setsFloor(step['env']))
        return [{ job: id, why: declared ? 'unread' : 'none' }]
    }
    return Object.entries(workflow['jobs']).flatMap(judge)
}
