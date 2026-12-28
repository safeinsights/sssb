import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { upgradeSection } from '../../scripts/release-notes.mjs'
import { pluginUpdateCommands, USER_SCOPE_NOTE } from '../../packages/tools/src/commands/plugin-commands.js'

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
    it('gives the same commands, and says what a user-scope install changes', () => {
        expect(shellBlocks(text())).toContain(commands('<commit>', repo).join('\n'))
        expect(flat(text())).toContain(USER_SCOPE_NOTE)
        expect(flat(text())).toContain('--scope user')
    })
})

it('fills the commit into the release notes’ commands where the caller knows it', () => {
    const sha = 'a'.repeat(40)
    expect(shellBlocks(upgradeSection({ version: '9.0.0', sha }))).toContain(commands(sha).join('\n'))
})

it('leaves no page that gives the update without the add', () => {
    for (const file of ['docs/adopting.md', 'docs/adopting-reference.md', 'plugins/sssb/commands/upgrade.md'])
        for (const [, after = ''] of read(file).matchAll(/claude plugin marketplace update sssb([\s\S]{0,200})/g))
            expect(after, file).toContain('claude plugin update sssb@sssb')
    expect(read('docs/adopting.md')).not.toContain('claude plugin update sssb@sssb')
    expect(flat(read('docs/adopting.md'))).toContain('`pnpm exec sssb doctor` prints the commands')
})
