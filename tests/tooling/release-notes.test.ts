import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { check as prettierCheck, resolveConfig } from 'prettier'
import { changesetReleases, isChangesetName as releaseIsChangesetName } from '../../scripts/release.mjs'
import {
    assembleNotes,
    changelogEntry,
    isChangesetName,
    lintChangeset,
    lintChangesets,
    main,
    readChangesets,
    releaseNotes,
    withChangelogEntry,
} from '../../scripts/release-notes.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * scripts/release-notes.mjs assembles ADR-0014 P7's release notes from `.changeset/*.md`: the four sections an adopter
 * reads, then "Other changes", each entry with its What changed, To adopt and Now deletable. Fixtures are changesets
 * in every shape that matters, including the empty "no adopter effect" one and invalid ones; the git cases drive
 * `--since` and `--at` against real repositories, which is how a release candidate's notes and a finished release's
 * notes are regenerated after `changeset version` has deleted the files.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = path.join(ROOT, 'scripts/release-notes.mjs')

type Entry = {
    pkg?: string
    bump?: string
    title?: string
    kind: string
    action: string
    changed?: string
    adopt?: string
    deletable?: string
    extra?: string
}

/** A changeset in the shape `.changeset/README.md` gives. */
function changeset({
    pkg = '@sssb/kit',
    bump = 'minor',
    title = 'A change',
    kind,
    action,
    changed = 'It changed.',
    adopt = action === 'none' ? undefined : 'Do the thing.',
    deletable,
    extra = '',
}: Entry) {
    return [
        '---',
        `'${pkg}': ${bump}`,
        '---',
        '',
        `### ${title}`,
        '',
        `**Kind.** ${kind}`,
        '',
        `**Action.** ${action}`,
        '',
        `**What changed.** ${changed}`,
        ...(adopt ? ['', `**To adopt.** ${adopt}`] : []),
        ...(deletable ? ['', `**Now deletable.** ${deletable}`] : []),
        ...(extra ? ['', extra] : []),
        '',
    ].join('\n')
}

const EMPTY = '---\n---\n'

const asList = (files: Record<string, string>) => Object.entries(files).map(([file, text]) => ({ file, text }))

describe('assembleNotes', () => {
    const files = {
        '.changeset/a-seam.md': changeset({ kind: 'seam', action: 'required', title: 'A seam gains a hook' }),
        '.changeset/b-migration.md': changeset({ kind: 'migration', action: 'optional', title: 'A table is added' }),
        '.changeset/c-operator.md': changeset({ kind: 'operator', action: 'required', title: 'A secret is required' }),
        '.changeset/d-scaffold.md': changeset({ kind: 'scaffold', action: 'required', title: 'The starter moved' }),
        '.changeset/e-other.md': changeset({ kind: 'none', action: 'none', bump: 'patch', title: 'A label is fixed' }),
        '.changeset/f-nothing.md': EMPTY,
    }

    it('files each entry under its Kind, in the order ADR-0014 part 10 lists the sections', () => {
        const { markdown } = assembleNotes(asList(files), { version: '0.2.0' })
        const headings = [...markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1])
        expect(headings).toEqual([
            'Upgrading to this release',
            'Seam changes',
            'Framework migrations',
            'Operator actions',
            'Scaffold changes to apply by hand',
            'Other changes',
        ])
        const section = (name: string) => markdown.split(new RegExp(`^## ${name}$`, 'm'))[1].split(/^## /m)[0]
        expect(section('Seam changes')).toMatch(/### A seam gains a hook/)
        expect(section('Framework migrations')).toMatch(/### A table is added/)
        expect(section('Operator actions')).toMatch(/### A secret is required/)
        expect(section('Scaffold changes to apply by hand')).toMatch(/### The starter moved/)
        expect(section('Other changes')).toMatch(/### A label is fixed/)
        expect(markdown).toMatch(/^# Release notes: v0\.2\.0\n/)
    })

    it('says what the adopter does: the entry keeps What changed, To adopt and Now deletable, and drops Kind and Action', () => {
        const { markdown } = assembleNotes(
            asList({
                '.changeset/x.md': changeset({
                    kind: 'seam',
                    action: 'required',
                    changed: 'The registry takes a hook.',
                    adopt: 'Register it in `app-config/hooks.ts`.',
                    deletable: 'A wrapper around the registry.',
                }),
            }),
        )
        expect(markdown).toMatch(/Action: required · `@sssb\/kit`\n/)
        expect(markdown).toMatch(/\*\*What changed\.\*\* The registry takes a hook\./)
        expect(markdown).toMatch(/\*\*To adopt\.\*\* Register it in `app-config\/hooks\.ts`\./)
        expect(markdown).toMatch(/\*\*Now deletable\.\*\* A wrapper around the registry\./)
        expect(markdown).not.toMatch(/\*\*Kind\.\*\*/)
        expect(markdown).not.toMatch(/\*\*Action\.\*\*/)
    })

    it('lists a section that has nothing as "None.", but leaves out an empty "Other changes"', () => {
        const { markdown } = assembleNotes(
            asList({ '.changeset/x.md': changeset({ kind: 'seam', action: 'required' }) }),
        )
        expect(markdown).toMatch(/## Framework migrations\n\nNone\./)
        expect(markdown).toMatch(/## Operator actions\n\nNone\./)
        expect(markdown).not.toMatch(/Other changes/)
    })

    it('counts an empty "no adopter effect" changeset and does not list it', () => {
        const { markdown, entries, empty } = assembleNotes(asList(files))
        expect(entries).toBe(5)
        expect(empty).toBe(1)
        expect(markdown).toMatch(
            /5 changes, 3 requiring action\. 1 change has no adopter-visible effect and is not listed\./,
        )
        // a release of nothing but empty changesets still has all its headings
        const none = assembleNotes(asList({ '.changeset/e.md': EMPTY }))
        expect(none.markdown).toMatch(
            /No change in this release asks anything of an adopter\. 1 change has no adopter-visible effect and is not listed\./,
        )
        expect(none.markdown).toMatch(/## Seam changes\n\nNone\./)
    })

    it('puts what the adopter must do first: required, then optional, then none, then by file name', () => {
        const { markdown } = assembleNotes(
            asList({
                '.changeset/a.md': changeset({ kind: 'operator', action: 'none', bump: 'patch', title: 'Third' }),
                '.changeset/b.md': changeset({ kind: 'operator', action: 'optional', title: 'Second' }),
                '.changeset/c.md': changeset({ kind: 'operator', action: 'required', title: 'First, by action' }),
                '.changeset/d.md': changeset({ kind: 'operator', action: 'required', title: 'First, by name' }),
            }),
        )
        const order = [...markdown.matchAll(/^### (.+)$/gm)].map((m) => m[1])
        expect(order).toEqual(['First, by action', 'First, by name', 'Second', 'Third'])
    })

    it('lists every package an entry names', () => {
        const text = changeset({ kind: 'scaffold', action: 'required' }).replace(
            "'@sssb/kit': minor",
            "'@sssb/tools': minor\n'@sssb/kit': patch",
        )
        // action required with a patch is refused, so this is also the "one entry, two packages" shape
        const ok = text.replace("'@sssb/kit': patch", "'@sssb/kit': minor")
        expect(assembleNotes(asList({ '.changeset/x.md': ok })).markdown).toMatch(
            /Action: required · `@sssb\/tools`, `@sssb\/kit`\n/,
        )
    })

    it('keeps a fenced snippet in To adopt as written, `#` comments and all', () => {
        const snippet = ['```bash', '# from the app root', 'pnpm up @sssb/kit', '```'].join('\n')
        const { markdown } = assembleNotes(
            asList({ '.changeset/x.md': changeset({ kind: 'seam', action: 'required', adopt: `Run:\n\n${snippet}` }) }),
        )
        expect(markdown).toContain(snippet)
        // and a Kind or Action line shown inside a fence is documentation, not the entry's own
        const doc = ['```md', '**Kind.** seam', '**Action.** required', '```'].join('\n')
        const withDoc = assembleNotes(
            asList({ '.changeset/x.md': changeset({ kind: 'seam', action: 'required', extra: doc }) }),
        ).markdown
        expect(withDoc).toContain(doc)
    })

    it('is byte for byte the same on every run, and in any order the files arrive', () => {
        const a = assembleNotes(asList(files), { version: '0.2.0' }).markdown
        const b = assembleNotes(asList(files).reverse(), { version: '0.2.0' }).markdown
        expect(b).toBe(a)
        expect(a).not.toMatch(/20\d\d-\d\d-\d\d/)
        expect(a.endsWith('\n')).toBe(true)
        expect(a.endsWith('\n\n')).toBe(false)
    })

    it('omits the version from the heading when none is given', () => {
        expect(assembleNotes(asList(files)).markdown).toMatch(/^# Release notes\n/)
    })

    describe('refuses a changeset that is not a readable entry, and says which file and why', () => {
        const bad: [string, string, RegExp][] = [
            ['no title', "---\n'@sssb/kit': minor\n---\n\nwords\n", /the body starts with a `### title` line/],
            [
                'an unknown kind',
                changeset({ kind: 'api', action: 'required' }),
                /`\*\*Kind\.\*\* api` must be one of seam, migration, operator, scaffold, none/,
            ],
            [
                'a missing action',
                changeset({ kind: 'seam', action: 'required' }).replace(/\*\*Action\.\*\*.*\n\n/, ''),
                /missing `\*\*Action\.\*\*`/,
            ],
            [
                'a required action with no To adopt',
                changeset({ kind: 'seam', action: 'required', adopt: '' }),
                /action required needs `\*\*To adopt\.\*\*`/,
            ],
            [
                'a required action as a patch',
                changeset({ kind: 'seam', action: 'required', bump: 'patch' }),
                /action required breaks an adopter who does nothing, so it is a minor/,
            ],
            ['a major', changeset({ kind: 'seam', action: 'required', bump: 'major' }), /must be patch or minor/],
            [
                'a package that is not @sssb/*',
                changeset({ kind: 'seam', action: 'required', pkg: 'showcase' }),
                /not an @sssb\/\* package/,
            ],
            [
                'a body on an empty changeset',
                '---\n---\n\nsome text\n',
                /an empty changeset \(no packages\) has no body/,
            ],
            [
                'frontmatter that is not one package per line',
                "---\n'@sssb/kit': minor, '@sssb/tools': minor\n---\n\n### T\n",
                /cannot read the frontmatter line/,
            ],
            ['no frontmatter', '### T\n', /no frontmatter/],
        ]
        it.each(bad)('%s', (_name, text, problem) => {
            let error: Error | undefined
            try {
                assembleNotes(
                    asList({
                        '.changeset/good.md': changeset({ kind: 'seam', action: 'required' }),
                        '.changeset/bad.md': text,
                    }),
                )
            } catch (e) {
                error = e as Error
            }
            expect(error?.name).toBe('ChangesetProblems')
            expect(error?.message).toMatch(problem)
            // every problem names its file, and the good one is not blamed
            expect(error?.message.split('\n').every((l) => l.startsWith('.changeset/bad.md: '))).toBe(true)
        })

        it('reports every bad changeset, not just the first', () => {
            expect(() => assembleNotes(asList({ '.changeset/one.md': '### x', '.changeset/two.md': '### y' }))).toThrow(
                /one\.md: no frontmatter[\s\S]*two\.md: no frontmatter/,
            )
        })
    })
})

/** Every changeset under `root` assembles, lands in a section and is blamed for nothing; how many there were. */
function assemblesEveryOne(root: string): number {
    expect(lintChangesets(root)).toEqual([])
    const changesets = readChangesets(root)
    const { markdown, entries, empty } = releaseNotes(root)
    expect(entries + empty).toBe(changesets.length)
    for (const { text } of changesets) {
        const title = /^### (.+)$/m.exec(text.split('---').slice(2).join('---'))?.[1]
        if (title) expect(markdown).toContain(`### ${title}`)
    }
    return changesets.length
}

describe("this repository's own changesets", () => {
    // Right after a release `.changeset/` holds none, and this case then checks nothing; the next one holds the same
    // check to a tree that always has some.
    it('assemble, every one of them lands in a section, and none is blamed', () => {
        assemblesEveryOne(ROOT)
    })

    it('the same check, over a .changeset/ that is never empty', () => {
        const root = makeTestTmpDir('sssb-notes-own-')
        mkdirSync(path.join(root, '.changeset'))
        for (const name of ['README.md', 'config.json']) {
            copyFileSync(path.join(ROOT, '.changeset', name), path.join(root, '.changeset', name))
        }
        writeFileSync(
            path.join(root, '.changeset/a-seam.md'),
            changeset({ kind: 'seam', action: 'required', title: 'A seam gains a hook' }),
        )
        writeFileSync(path.join(root, '.changeset/b-nothing.md'), EMPTY)
        expect(assemblesEveryOne(root)).toBe(2)
    })

    it('reads the same names as release.mjs does: what Changesets itself reads as a changeset', () => {
        for (const name of [
            'a.md',
            'README.md',
            'readme.md',
            'AGENTS.md',
            'CLAUDE.md',
            'GEMINI.md',
            'claude.md',
            '.hidden.md',
            'config.json',
            'notes.txt',
        ]) {
            expect(isChangesetName(name), name).toBe(releaseIsChangesetName(name))
        }
    })
})

/** A repository whose `.changeset/` holds these files, committed; returns helpers to move it along. */
function repo(initial: Record<string, string>) {
    const dir = makeTestTmpDir('sssb-notes-repo-')
    const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
            cwd: dir,
            encoding: 'utf8',
            env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
        }).trim()
    const write = (files: Record<string, string | null>) => {
        mkdirSync(path.join(dir, '.changeset'), { recursive: true })
        for (const [name, text] of Object.entries(files)) {
            if (text === null) rmSync(path.join(dir, '.changeset', name))
            else writeFileSync(path.join(dir, '.changeset', name), text)
        }
    }
    const commit = (message: string) => {
        git('add', '-A')
        git('commit', '-q', '--no-verify', '-m', message)
        return git('rev-parse', 'HEAD')
    }
    git('init', '-q', '-b', 'main')
    write(initial)
    commit('first')
    return { dir, git, write, commit }
}

const SEAM = (title: string) => changeset({ kind: 'seam', action: 'required', title })

describe('--since and --at: the notes of a release candidate, and of a release after it deleted its changesets', () => {
    it('--since keeps only the changesets added after the ref, and only those still there', () => {
        const r = repo({ 'old.md': SEAM('Old one'), 'gone.md': SEAM('Gone one') })
        r.git('tag', 'v0.1.0-rc.1')
        r.write({ 'new.md': SEAM('New one'), 'gone.md': null })
        r.commit('second')
        const { markdown } = releaseNotes(r.dir, { since: 'v0.1.0-rc.1' })
        expect(markdown).toMatch(/### New one/)
        expect(markdown).not.toMatch(/Old one/)
        expect(markdown).not.toMatch(/Gone one/)
    })

    it('--since lists a file that is new, and an edited one only as a correction, and says its range', () => {
        const r = repo({ 'old.md': SEAM('Old one') })
        r.git('tag', 'v1')
        r.write({ 'old.md': SEAM('Old one, corrected'), 'later.md': SEAM('Later') })
        r.commit('second')
        const { markdown } = releaseNotes(r.dir, { since: 'v1', version: '2' })
        expect(markdown).toMatch(/^# Release notes: v2\n\nChanges since v1\.\n/)
        const [sections, corrections] = markdown.split('## Corrections to earlier notes')
        expect(sections).toMatch(/### Later/)
        expect(sections).not.toMatch(/Old one/)
        expect(corrections).toMatch(/edited after v1\. If you acted on the earlier text, read them again\./)
        expect(corrections).toMatch(/### Old one, corrected/)
        // nothing edited, no heading
        r.git('tag', 'v2')
        expect(releaseNotes(r.dir, { since: 'v2' }).markdown).not.toMatch(/Corrections/)
    })

    it('--at regenerates a release from the commit before it, after `changeset version` deleted the files', () => {
        const r = repo({ 'a.md': SEAM('A'), 'b.md': changeset({ kind: 'operator', action: 'optional', title: 'B' }) })
        const notes = releaseNotes(r.dir, { version: '0.2.0' }).markdown
        // the release commit: every changeset deleted
        r.write({ 'a.md': null, 'b.md': null })
        r.commit('chore: release v0.2.0')
        expect(readChangesets(r.dir, { at: 'HEAD' })).toEqual([])
        const again = releaseNotes(r.dir, { at: 'HEAD^', version: '0.2.0' }).markdown
        expect(again).toBe(notes)
    })

    it('--at and --since together: what was added between two revisions', () => {
        const r = repo({ 'a.md': SEAM('A') })
        r.git('tag', 'one')
        r.write({ 'b.md': SEAM('B') })
        r.git('tag', '-f', 'one')
        const two = r.commit('b')
        r.write({ 'c.md': SEAM('C') })
        r.commit('c')
        const { markdown } = releaseNotes(r.dir, { since: 'one', at: two })
        expect(markdown).not.toMatch(/### A\n/)
        expect(markdown).toMatch(/### B\n/)
        expect(markdown).not.toMatch(/### C\n/)
    })

    it('judges the revision it reads: a malformed changeset in the past is still refused', () => {
        const r = repo({ 'a.md': '### no frontmatter' })
        expect(() => releaseNotes(r.dir, { at: 'HEAD' })).toThrow(/\.changeset\/a\.md: no frontmatter/)
    })
})

describe('the command line', () => {
    /** A scratch copy of the repository's layout around the script, which finds its root from where it lives. */
    function layout(files: Record<string, string>) {
        const dir = makeTestTmpDir('sssb-notes-cli-')
        mkdirSync(path.join(dir, 'scripts'))
        mkdirSync(path.join(dir, '.changeset'))
        copyFileSync(SCRIPT, path.join(dir, 'scripts', 'release-notes.mjs'))
        for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, '.changeset', name), text)
        const run = (...args: string[]) =>
            spawnSync(process.execPath, [path.join(dir, 'scripts', 'release-notes.mjs'), ...args], {
                cwd: dir,
                encoding: 'utf8',
            })
        return { dir, run }
    }

    it('prints the notes, exits 0, and writes them to --out when asked', () => {
        const { dir, run } = layout({ 'a.md': SEAM('A'), 'README.md': 'not a changeset' })
        const printed = run('--version', '0.2.0')
        expect(printed.status).toBe(0)
        expect(printed.stdout).toMatch(/^# Release notes: v0\.2\.0\n[\s\S]*### A\n/)
        const out = path.join(dir, 'out.md')
        const written = run('--version', '0.2.0', '--out', out)
        expect(written.status).toBe(0)
        expect(written.stdout).toBe('')
        expect(readFileSync(out, 'utf8')).toBe(printed.stdout)
    })

    it('exits 1 and names the file when a changeset is malformed, printing no notes', () => {
        const { run } = layout({ 'a.md': SEAM('A'), 'bad.md': '---\n---\n\ntext\n' })
        const result = run()
        expect(result.status).toBe(1)
        expect(result.stdout).toBe('')
        expect(result.stderr).toMatch(/^\.changeset\/bad\.md: an empty changeset \(no packages\) has no body/m)
    })

    it('--check prints nothing for good changesets, and the problems for bad ones', () => {
        expect(layout({ 'a.md': SEAM('A'), 'n.md': EMPTY }).run('--check')).toMatchObject({
            status: 0,
            stdout: '',
            stderr: '',
        })
        const bad = layout({ 'bad.md': '### x' }).run('--check')
        expect(bad.status).toBe(1)
        expect(bad.stderr).toMatch(/bad\.md: no frontmatter/)
    })

    it('exits 1 on an unknown argument or a flag with no value, and an unreadable ref', () => {
        const { run } = layout({ 'a.md': SEAM('A') })
        const refused = (args: string[], message: RegExp) => {
            const result = run(...args)
            expect(result.status, args.join(' ')).toBe(1)
            expect(result.stderr, args.join(' ')).toMatch(message)
        }
        refused(['--nope'], /^unknown argument --nope$/m)
        refused(['--version'], /^--version needs a value$/m)
        refused(['--since'], /^--since needs a value$/m)
        // not a git repository at all
        refused(['--since', 'v1'], /^git ls-tree failed: fatal: not a git repository/m)
    })

    it('main takes the root, so the real repository can be judged in-process too', () => {
        expect(main(['--check'], ROOT)).toBe(0)
        expect(readdirSync(path.join(ROOT, '.changeset')).length).toBeGreaterThan(0)
    })
})

describe('the shape lint, where the notes depend on it', () => {
    it('reports only the frontmatter when a frontmatter line cannot be read, not a pile of consequences', () => {
        expect(lintChangeset("---\n'@sssb/kit': minor, '@sssb/tools': minor\n---\n\n### T\n")).toEqual([
            expect.stringMatching(/^cannot read the frontmatter line/),
        ])
    })

    it('puts entries of one section and action in file-name order, whatever order they arrive in', () => {
        const one = changeset({ kind: 'seam', action: 'required', title: 'Alpha' })
        const two = changeset({ kind: 'seam', action: 'required', title: 'Beta' })
        const forward = assembleNotes(asList({ '.changeset/a.md': one, '.changeset/b.md': two })).markdown
        const backward = assembleNotes(asList({ '.changeset/b.md': two, '.changeset/a.md': one })).markdown
        expect(backward).toBe(forward)
        expect(forward.indexOf('### Alpha')).toBeLessThan(forward.indexOf('### Beta'))
    })

    it('closes a fence only with a fence at least as long, so a longer fence can show a shorter one', () => {
        const nested = ['````md', '```bash', '# not a heading', '```', '# nor is this', '````'].join('\n')
        expect(lintChangeset(changeset({ kind: 'seam', action: 'required', adopt: `See:\n\n${nested}` }))).toEqual([])
        // ...and a real heading after the fence closes is still caught
        expect(
            lintChangeset(changeset({ kind: 'seam', action: 'required', adopt: `See:\n\n${nested}\n\n# Real` })),
        ).toEqual([expect.stringMatching(/no `#` or `##` heading/)])
    })
})

describe('what the lint accepts must read the same in the notes', () => {
    it('refuses a body that starts with a fence, which would be cut as the title', () => {
        const text = changeset({ kind: 'seam', action: 'required' }).replace(
            '### A change',
            '```sh\necho hi\n```\n\n### A change',
        )
        expect(lintChangeset(text)).toEqual([expect.stringMatching(/starts with a `### title` line/)])
    })

    it('refuses a code fence that is never closed, which would swallow the entries after it', () => {
        const open = changeset({ kind: 'seam', action: 'required', adopt: 'Run:\n\n```sh\npnpm up' })
        expect(lintChangeset(open)).toEqual([expect.stringMatching(/code fence is never closed/)])
        expect(() => assembleNotes(asList({ '.changeset/a.md': open }))).toThrow(/never closed/)
    })

    it('keeps the blank lines inside a code block as written, and still collapses them outside', () => {
        const code = ['```py', 'def a(): pass', '', '', 'def b(): pass', '```'].join('\n')
        const entry = changeset({ kind: 'seam', action: 'required', adopt: `Run:\n\n${code}\n\n\n\nThen stop.` })
        const { markdown } = assembleNotes(asList({ '.changeset/a.md': entry }))
        expect(markdown).toContain(code)
        // the three blank lines after the closing fence became one
        expect(markdown).toContain('```\n\nThen stop.')
    })

    it('refuses a second `###` heading in a body, which would read as another change', () => {
        const text = changeset({ kind: 'seam', action: 'required', extra: '### Details\n\nmore' })
        expect(lintChangeset(text)).toEqual([expect.stringMatching(/one `###` heading, its title/)])
        expect(lintChangeset(changeset({ kind: 'seam', action: 'required', extra: '#### Details\n\nmore' }))).toEqual(
            [],
        )
    })

    it('reads what Changesets reads: a BOM, a blank line first, comments, a quoted bump', () => {
        const base = changeset({ kind: 'seam', action: 'required' })
        expect(lintChangeset('\uFEFF' + base)).toEqual([])
        expect(lintChangeset('\n\n' + base)).toEqual([])
        expect(lintChangeset(base.replace("'@sssb/kit': minor", "# why\n'@sssb/kit': minor # a comment"))).toEqual([])
        expect(lintChangeset(base.replace("'@sssb/kit': minor", "'@sssb/kit': 'minor'"))).toEqual([])
        // and the notes of a BOM file have a clean entry
        const { markdown } = assembleNotes(asList({ '.changeset/a.md': '\uFEFF' + base }))
        expect(markdown).toMatch(/### A change\n\nAction: required/)
    })

    it('refuses what Changesets refuses: an unquoted @name, a duplicate package, a closing --- with text after it', () => {
        const base = changeset({ kind: 'seam', action: 'required' })
        expect(lintChangeset(base.replace("'@sssb/kit': minor", '@sssb/kit: minor'))).toEqual([
            expect.stringMatching(/cannot read the frontmatter line/),
        ])
        expect(lintChangeset(base.replace("'@sssb/kit': minor", "'@sssb/kit': minor\n'@sssb/kit': minor"))).toEqual([
            expect.stringMatching(/@sssb\/kit is named twice/),
        ])
        expect(lintChangeset(base.replace('---\n\n### A change', '--- ### A change'))).toEqual([
            expect.stringMatching(/no frontmatter/),
        ])
    })

    it('refuses a revision that starts with `-`, which git would read as an option', () => {
        const r = repo({ 'a.md': SEAM('A') })
        expect(() => readChangesets(r.dir, { since: '-R' })).toThrow(/not a revision: -R/)
        expect(() => readChangesets(r.dir, { at: '-r' })).toThrow(/not a revision: -r/)
        // main reads a value that starts with `-` as a missing one, whatever the flag, before any revision is read
        const said = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            for (const [flag, value] of [
                ['--since', '-R'],
                ['--version', '-v1'],
                ['--out', '-x'],
            ]) {
                said.mockClear()
                expect(main([flag, value], r.dir), flag).toBe(1)
                expect(
                    said.mock.calls.map((call) => String(call[0])),
                    flag,
                ).toEqual([`${flag} needs a value`])
            }
        } finally {
            said.mockRestore()
        }
    })

    it('says what git said when a revision does not exist', () => {
        const r = repo({ 'a.md': SEAM('A') })
        expect(() => readChangesets(r.dir, { at: 'nope' })).toThrow(
            /git ls-tree failed: fatal: Not a valid object name nope/,
        )
    })
})

describe("the notes are a file in the release commit, so they hold to the repository's own gates", () => {
    const target = path.join(ROOT, 'docs/releases/v0.2.0.md')
    const clean = async (markdown: string) =>
        prettierCheck(markdown, { ...(await resolveConfig(target, { editorconfig: true })), filepath: target })

    it('are prettier-clean (`pnpm lint` checks every markdown file, and a red release commit blocks the publish)', async () => {
        const everything = {
            '.changeset/a.md': changeset({ kind: 'seam', action: 'required', title: 'A', deletable: 'Old code.' }),
            '.changeset/b.md': changeset({ kind: 'migration', action: 'optional', title: 'B' }),
            '.changeset/c.md': changeset({ kind: 'operator', action: 'none', bump: 'patch', title: 'C' }),
            '.changeset/d.md': changeset({ kind: 'none', action: 'none', bump: 'patch', title: 'D' }),
            '.changeset/e.md': EMPTY,
        }
        expect(await clean(assembleNotes(asList(everything), { version: '0.2.0' }).markdown)).toBe(true)
        expect(await clean(assembleNotes(asList({ '.changeset/e.md': EMPTY })).markdown)).toBe(true)
        const withCorrections = assembleNotes(asList(everything), {
            since: 'v0.1.0',
            corrections: asList({ '.changeset/z.md': changeset({ kind: 'seam', action: 'required', title: 'Z' }) }),
        })
        expect(await clean(withCorrections.markdown)).toBe(true)
        // and the notes of the repository's own changesets, which is what a release would commit
        expect(await clean(releaseNotes(ROOT, { version: '0.2.0' }).markdown)).toBe(true)
    })

    it('never leave a run of blank lines outside a code block', () => {
        const { markdown } = assembleNotes(
            asList({
                '.changeset/a.md': changeset({ kind: 'seam', action: 'required', title: 'A' }),
                '.changeset/b.md': changeset({ kind: 'scaffold', action: 'required', title: 'B' }),
            }),
        )
        expect(markdown).not.toMatch(/\n\n\n/)
    })
})

describe('release.mjs reads the frontmatter the lint accepts', () => {
    // The `push` job (which holds the release key) reads each changeset with `changesetReleases`. A changeset the lint
    // and Changesets accept but that reader refused would pass every PR check and then stop the release in `push`.
    const body = '\n### T\n\n**Kind.** seam\n\n**Action.** required\n\n**What changed.** x\n\n**To adopt.** y\n'
    const forms: [string, string, string[]][] = [
        ['plain', "---\n'@sssb/kit': minor\n---\n", ['@sssb/kit']],
        ['a BOM', "﻿---\n'@sssb/kit': minor\n---\n", ['@sssb/kit']],
        ['blank lines first', "\n\n---\n'@sssb/kit': minor\n---\n", ['@sssb/kit']],
        ['a comment line', "---\n# why\n'@sssb/kit': minor\n---\n", ['@sssb/kit']],
        ['a trailing comment', "---\n'@sssb/kit': minor # why\n---\n", ['@sssb/kit']],
        ['a quoted bump', "---\n'@sssb/kit': 'minor'\n---\n", ['@sssb/kit']],
        ['double quotes', '---\n"@sssb/kit": minor\n---\n', ['@sssb/kit']],
        ['CRLF', "---\r\n'@sssb/kit': minor\r\n---\r\n", ['@sssb/kit']],
        ['two packages', "---\n'@sssb/kit': minor\n'@sssb/tools': minor\n---\n", ['@sssb/kit', '@sssb/tools']],
        ['a closing --- with trailing spaces', "---\n'@sssb/kit': minor\n---  \n", ['@sssb/kit']],
    ]
    it.each(forms)('%s', (_name, frontmatter, names) => {
        const text = frontmatter + body
        expect(lintChangeset(text)).toEqual([])
        expect(changesetReleases(text, 'x.md').map((r: { name: string }) => r.name)).toEqual(names)
    })

    it('reads an empty changeset as naming nothing', () => {
        expect(lintChangeset(EMPTY)).toEqual([])
        expect(changesetReleases(EMPTY, 'x.md')).toEqual([])
        expect(changesetReleases('---\n\n---\n', 'x.md')).toEqual([])
    })
})

describe('a fence under a list item is still a fence', () => {
    it('keeps its blank lines, and is closed by its own fence', () => {
        const nested = ['- Run:', '', '    ```py', '    a = 1', '', '', '    b = 2', '    ```'].join('\n')
        const { markdown } = assembleNotes(
            asList({
                '.changeset/a.md': changeset({ kind: 'seam', action: 'required', adopt: `Steps:\n\n${nested}` }),
            }),
        )
        expect(markdown).toContain('    a = 1\n\n\n    b = 2')
    })
})

describe('a fence closes only on a bare fence of its own character', () => {
    it('is not closed by a different character, so a heading inside it is still code', () => {
        const block = ['```md', '~~~', '# not a heading', '~~~', '```'].join('\n')
        expect(lintChangeset(changeset({ kind: 'seam', action: 'required', adopt: `See:\n\n${block}` }))).toEqual([])
        // opened with a tilde fence, a backtick line does not close it either
        const tilde = ['~~~md', '```', '# nor this', '```', '~~~'].join('\n')
        expect(lintChangeset(changeset({ kind: 'seam', action: 'required', adopt: `See:\n\n${tilde}` }))).toEqual([])
    })

    it('is not closed by a fence line that has an info string, which opens nothing inside code', () => {
        const block = ['```md', '```sh', '# not a heading', '```', '```'].join('\n')
        // the first bare ``` closes the block; the info-string line did not, and the final bare fence opens a new one
        expect(lintChangeset(changeset({ kind: 'seam', action: 'required', adopt: `See:\n\n${block}` }))).toEqual([
            expect.stringMatching(/code fence is never closed/),
        ])
    })
})

// safeinsights/sssb#337: Changesets writes no changelog (`changelog: false`), so no dependency's text reaches one;
// `release.mjs prepare` writes these, and `verify-release` writes them again from the release's parent commit and
// requires the staged files to be exactly that.
/** Titles the shape lint accepts that look most like markup: each must stay one paragraph as a changelog item. */
const TRICKY_TITLES = [
    '`code` first',
    '2026 plans',
    '1.5 times faster',
    '1234567890. Not a list',
    'A [link](https://example.invalid)',
    'Ünicode first',
    'a*b*c and snake_case_name',
    'Ends with a backslash \\',
    'A | B',
    'x <div> y',
]

describe('the changelogs, from the same changesets as the notes', () => {
    const files = {
        '.changeset/b-kit-patch.md': changeset({ kind: 'none', action: 'none', bump: 'patch', title: 'B patch' }),
        '.changeset/a-kit-minor.md': changeset({ kind: 'seam', action: 'required', title: 'A `minor` change' }),
        '.changeset/c-tools.md': changeset({ pkg: '@sssb/tools', kind: 'none', action: 'none', title: 'C tools' }),
        '.changeset/d-empty.md': EMPTY,
    }

    it("lists the titles of the entries naming the package, by the bump each gives it, and links the release's notes", () => {
        expect(changelogEntry(asList(files), { name: '@sssb/kit', version: '0.3.0' })).toBe(
            [
                '## 0.3.0',
                '',
                '### Minor Changes',
                '',
                '- A `minor` change',
                '',
                '### Patch Changes',
                '',
                '- B patch',
                '',
                'The release notes: https://github.com/safeinsights/sssb/blob/v0.3.0/docs/releases/v0.3.0.md',
                '',
            ].join('\n'),
        )
        // a member of the fixed group no entry names is released at the version too, and says so
        expect(changelogEntry(asList(files), { name: '@sssb/cdk', version: '0.3.0' })).toBe(
            '## 0.3.0\n\nNo changes in this release.\n\n' +
                'The release notes: https://github.com/safeinsights/sssb/blob/v0.3.0/docs/releases/v0.3.0.md\n',
        )
    })

    it('refuses a malformed changeset, as the notes do', () => {
        expect(() =>
            changelogEntry(asList({ '.changeset/x.md': '---\n"@sssb/kit": minor\n---\n\nno title\n' }), {
                name: '@sssb/kit',
                version: '0.3.0',
            }),
        ).toThrow(/x\.md: the body starts with a `### title` line/)
    })

    it('puts the entry above the newest version, or starts the file', () => {
        const entry = changelogEntry(asList(files), { name: '@sssb/tools', version: '0.3.0' })
        expect(withChangelogEntry(null, { name: '@sssb/tools', entry })).toBe(`# @sssb/tools\n\n${entry}`)
        expect(withChangelogEntry('', { name: '@sssb/tools', entry })).toBe(`# @sssb/tools\n\n${entry}`)
        const old = '# @sssb/tools\n\n## 0.2.0\n\n### Minor Changes\n\n- 1234567: ### Old\n\n    body\n'
        expect(withChangelogEntry(old, { name: '@sssb/tools', entry })).toBe(
            `# @sssb/tools\n\n${entry}\n## 0.2.0\n\n### Minor Changes\n\n- 1234567: ### Old\n\n    body\n`,
        )
        expect(withChangelogEntry('# @sssb/tools\n\nIntro.\n', { name: '@sssb/tools', entry })).toBe(
            `# @sssb/tools\n\nIntro.\n\n${entry}`,
        )
    })

    it('refuses a title that would open a markdown block as a list item, so no release commit fails `pnpm lint`', () => {
        // Each is a heading Prettier leaves alone, and a list item it rewrites or renders as something else (`- 1. Foo` is a
        // nested list, `- [x] Foo` a task box, `- [ref]: x` a link definition).
        const refused = [
            '1. Foo',
            '2) Foo',
            '1.',
            '2)',
            '123456789. Foo',
            '- foo',
            '* foo',
            '+ foo',
            '> quoted',
            '# deeper',
            '```js',
            '~~~',
            '___',
            '_ _ _',
            '__ __ __',
            '<b>x</b>',
            '| a | b |',
            '[ref]: x',
            '[^n]: x',
            '[ ] Foo',
            '[x] Foo',
            '*emphasis* first',
            '"Quoted" first',
            'a\r- b',
        ]
        for (const title of refused) {
            expect(lintChangeset(changeset({ kind: 'none', action: 'none', title })), title).toContain(
                'the title starts with a letter, a digit that does not number a list, or `inline code`: anything else could open a markdown block in the changelog',
            )
        }
        for (const title of TRICKY_TITLES) {
            expect(lintChangeset(changeset({ kind: 'none', action: 'none', title })), title).toEqual([])
        }
    })

    it("are prettier-clean, the repository's own changelogs and changesets included (`pnpm lint` checks them)", async () => {
        const target = path.join(ROOT, 'packages/kit/CHANGELOG.md')
        const clean = async (markdown: string) =>
            prettierCheck(markdown, { ...(await resolveConfig(target, { editorconfig: true })), filepath: target })
        for (const name of ['@sssb/kit', '@sssb/tools', '@sssb/cdk']) {
            const entry = changelogEntry(asList(files), { name, version: '0.3.0' })
            expect(await clean(withChangelogEntry(null, { name, entry })), name).toBe(true)
        }
        // the titles the lint lets through that look most like markup
        for (const title of TRICKY_TITLES) {
            const entry = changelogEntry(
                asList({ '.changeset/t.md': changeset({ kind: 'none', action: 'none', title }) }),
                {
                    name: '@sssb/kit',
                    version: '0.3.0',
                },
            )
            expect(await clean(withChangelogEntry(null, { name: '@sssb/kit', entry })), title).toBe(true)
        }
        const own = changelogEntry(readChangesets(ROOT), { name: '@sssb/kit', version: '0.99.0' })
        expect(await clean(withChangelogEntry(readFileSync(target, 'utf8'), { name: '@sssb/kit', entry: own }))).toBe(
            true,
        )
    })
})
