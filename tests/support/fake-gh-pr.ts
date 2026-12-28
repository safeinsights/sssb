import { chmodSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { makeTestTmpDir } from './tmp-dir'

/**
 * A `gh` for .github/scripts/int-pr.sh and retarget.sh: it answers only the three reads they make, for pull request 7 of
 * `o/r` with its head on `o/fork`, and fails on any other call, so a script that asked for something else reads nothing.
 * `--jq` is handed to the real jq with `-r`, as gh prints strings raw, so the scripts' filters are what is tested.
 */
export type PullRequestFacts = {
    /** The pull request's base NOW, or `null` for a read that fails. */
    base: string | null
    /** The pull request's timeline events, or `null` for a read that fails. */
    timeline?: { event: string; created_at?: string }[] | null
    /** The head branch's activity, or `null` for a read that fails. */
    activity?: { after: string; timestamp: string }[] | null
}

const FAKE_GH = `#!/usr/bin/env node
const { execFileSync } = require('node:child_process')
const facts = JSON.parse(process.env.FAKE_GH_FACTS)
const [command, ...args] = process.argv.slice(2)
let jq, method, path, paginate
const fields = []
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--jq') jq = args[++i]
    else if (args[i] === '-X') method = args[++i]
    else if (args[i] === '-f') fields.push(args[++i])
    else if (args[i] === '--paginate') paginate = true
    else path = args[i]
}
const reads = {
    'repos/o/r/pulls/7': () => facts.base === null ? null : { base: { ref: facts.base } },
    // The timeline is oldest first: unpaginated, a long one would leave the newest base change out.
    'repos/o/r/issues/7/timeline?per_page=100': () => (paginate ? facts.timeline : undefined),
    // A field without \`-X GET\` makes gh send a POST, so the query is answered only to a GET.
    'repos/o/fork/activity': () =>
        method === 'GET' && fields.join(' ') === 'ref=refs/heads/topic per_page=100' ? facts.activity : undefined,
}
const data = command === 'api' && reads[path] ? reads[path]() : undefined
if (data === undefined) {
    console.error('unexpected call: ' + process.argv.slice(2).join(' '))
    process.exit(1)
}
if (data === null) {
    // As gh api fails: the error's body on stdout, and a non-zero exit.
    console.log('{"message":"Server Error"}')
    process.exit(1)
}
const out = execFileSync('jq', ['-r', jq], { input: JSON.stringify(data) }).toString()
// gh prints a null as an empty line, where jq prints the word.
process.stdout.write(out.replace(/^null$/gm, ''))
`

/** The environment that puts the fake first on PATH, with what the scripts are given to ask it by. */
export function fakeGhPr(facts: PullRequestFacts): Record<string, string> {
    const bin = makeTestTmpDir('sssb-fake-gh-')
    const gh = path.join(bin, 'gh')
    writeFileSync(gh, FAKE_GH)
    chmodSync(gh, 0o755)
    return {
        PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`,
        PR_NUMBER: '7',
        REPO: 'o/r',
        HEAD_REPO: 'o/fork',
        HEAD_REF: 'topic',
        HEAD_SHA: 'a'.repeat(40),
        GH_TOKEN: 'unused',
        FAKE_GH_FACTS: JSON.stringify({ timeline: [], activity: [], ...facts }),
    }
}
