import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { upgradeSection } from '../../scripts/release-notes.mjs'
import {
    pluginUpdateCommands,
    REFUSED_ADD_NOTE,
    USER_SCOPE_NOTE,
} from '../../packages/tools/src/commands/plugin-commands.js'

/**
 * The commands that bring an installed plugin to the pinned commit (safeinsights/sssb#1278). `sssb pin` and
 * `sssb doctor` print them from one module; the release notes' script runs with no node_modules and the docs are prose,
 * so these hold each of their copies to it.
 */
const REPO = path.resolve(import.meta.dirname, '..', '..')
const read = (file: string) => readFileSync(path.join(REPO, file), 'utf8')

const commands = (ref: string, repo = 'safeinsights/sssb') =>
    pluginUpdateCommands({
        source: { source: 'github', repo },
        ref,
        marketplace: 'sssb',
        plugins: ['sssb@sssb'],
        scope: 'project',
    })

/** A document's shell blocks, the indentation a list gives them taken off. */
const shellBlocks = (text: string) =>
    [...text.matchAll(/^([ \t]*)```sh\n([\s\S]*?)^[ \t]*```$/gm)].map(([, indent = '', body = '']) =>
        body
            .split('\n')
            .map((line) => line.slice(indent.length))
            .join('\n')
            .trim(),
    )

/** Prose as one line, so a sentence is found wherever it wraps. */
const flat = (text: string) => text.replace(/\s+/g, ' ')

describe('pluginUpdateCommands', () => {
    it('adds the marketplace at the commit before it updates, which alone would leave the old one', () => {
        expect(commands('<commit>')).toEqual([
            "claude plugin marketplace add 'safeinsights/sssb#<commit>' --scope project",
            'claude plugin marketplace update sssb',
            'claude plugin update sssb@sssb --scope project',
        ])
    })
})

// A plugin's file names SSSB's repository only as a link to a file of it, so it takes `<repo>` from the settings too.
describe.each([
    ['the release notes', 'safeinsights/sssb', () => upgradeSection({ version: '9.0.0' })],
    ['the reference', 'safeinsights/sssb', () => read('docs/adopting-reference.md')],
    ['/sssb:upgrade', '<repo>', () => read('plugins/sssb/commands/upgrade.md')],
])('%s', (_, repo, text) => {
    it('gives the same commands, and says what a user-scope install and a refused `add` mean', () => {
        expect(shellBlocks(text())).toContain(commands('<commit>', repo).join('\n'))
        expect(flat(text())).toContain(USER_SCOPE_NOTE)
        expect(flat(text())).toContain('--scope user')
        expect(flat(text())).toContain(REFUSED_ADD_NOTE)
    })
})

it('fills the commit into the release notes’ commands where the caller knows it', () => {
    const sha = 'a'.repeat(40)
    expect(shellBlocks(upgradeSection({ version: '9.0.0', sha }))).toContain(commands(sha).join('\n'))
})

/** Where a page gives `marketplace update` with no `marketplace add` leading into it. */
const withoutAdd = (text: string) =>
    [...text.matchAll(/claude plugin marketplace update sssb/g)].filter(
        ({ index }) => !text.slice(Math.max(0, index - 200), index).includes("claude plugin marketplace add '"),
    )

it('leaves no page that gives the update without the add', () => {
    // The sentence this replaced, so the search is seen to find one.
    expect(
        withoutAdd('runs `claude plugin marketplace update sssb` and `claude plugin update sssb@sssb --scope project`'),
    ).toHaveLength(1)
    for (const text of [
        upgradeSection({ version: '9.0.0' }),
        read('docs/adopting-reference.md'),
        read('plugins/sssb/commands/upgrade.md'),
    ])
        expect(withoutAdd(text)).toEqual([])
    expect(read('docs/adopting.md')).not.toContain('claude plugin update sssb@sssb')
    expect(read('docs/adopting.md')).not.toContain('claude plugin marketplace update')
    expect(flat(read('docs/adopting.md'))).toContain('`pnpm exec sssb doctor` prints the commands')
})

// safeinsights/sssb#1292: a first install takes the commit Claude Code already holds the marketplace at.
it.each(['docs/adopting.md', 'docs/adopting-reference.md'])(
    'gives the marketplace step ahead of the install in %s',
    (file) => {
        expect(flat(read(file))).toMatch(
            /claude plugin marketplace add 'safeinsights\/sssb#<commit>' --scope project.{0,80}claude plugin install sssb@sssb/,
        )
    },
)
