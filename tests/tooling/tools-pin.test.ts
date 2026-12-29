import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { pinReport } from '../../packages/tools/src/commands/doctor-pins.js'
import { secretScanFloorReport } from '../../packages/tools/src/commands/doctor-secret-scan.js'
import { planPins } from '../../packages/tools/src/commands/pin.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `sssb pin` (packages/tools/src/commands/pin.js, adoption review follow-up 7): one command that raises the workflow's
 * `uses:` pin and the plugin marketplace's `ref` to the installed kit's release commit. Driven as a child process in a
 * scratch workspace laid out as pnpm lays an adopter's out (the kit installed under the app's `node_modules`, so the
 * command finds it the way `sssb doctor` does), and the files it leaves are judged by doctor's own pin report.
 */
const SSSB = path.resolve(__dirname, '../../packages/tools/bin/sssb.js')
const NEW = 'c'.repeat(40)
const OLD = 'a'.repeat(40)
const REPOSITORY = { type: 'git', url: 'git+https://github.com/safeinsights/sssb.git' }

type Run = { status: number | null; stdout: string; stderr: string }

function sssb(cwd: string, args: string[]): Run {
    const result = spawnSync(process.execPath, [SSSB, ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_ACTIONS: '' },
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function write(file: string, text: string) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
}

const read = (ws: string, file: string) => readFileSync(path.join(ws, file), 'utf8')

const WORKFLOW = [
    'name: checks',
    'on:',
    '    pull_request:',
    'jobs:',
    '    sssb:',
    `        uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD} # @sssb/create 0.2.0`,
    '        permissions:',
    '            contents: read',
    '    elsewhere:',
    '        uses: someone/else/.github/workflows/scan.yml@main',
    '',
].join('\n')

/** Multi-line, 4-space, with an inline array: what Prettier leaves, which a re-print of the JSON would not. */
const settings = (ref: string | null) =>
    [
        '{',
        '    "extraKnownMarketplaces": {',
        '        "sssb": {',
        '            "source": {',
        '                "source": "github",',
        `                "repo": "safeinsights/sssb"${ref === null ? '' : ','}`,
        ...(ref === null ? [] : [`                "ref": "${ref}"`]),
        '            }',
        '        }',
        '    },',
        '    "enabledPlugins": { "sssb@sssb": true },',
        '    "permissions": { "allow": ["Bash(pnpm:*)", "Bash(git:*)"] }',
        '}',
        '',
    ].join('\n')

type Options = {
    stamp?: string | null
    repository?: unknown
    workflow?: string | null
    settings?: string | null
    /** The root package.json's `@sssb/tools` range; left out, the root names none. */
    tools?: string
}

/** A workspace with one app that installs a stand-in `@sssb/kit` 0.3.0, and the two pins at `OLD`. */
function workspace(prefix: string, options: Options = {}) {
    const ws = realpathSync(makeTestTmpDir(`sssb-pin-${prefix}-`))
    write(path.join(ws, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n")
    write(
        path.join(ws, 'package.json'),
        JSON.stringify({
            name: 'ws',
            private: true,
            ...(options.tools === undefined ? {} : { devDependencies: { '@sssb/tools': options.tools } }),
        }),
    )
    write(path.join(ws, 'apps', 'web', 'package.json'), JSON.stringify({ name: 'web' }))
    const kit = path.join(ws, 'apps', 'web', 'node_modules', '@sssb', 'kit')
    write(
        path.join(kit, 'package.json'),
        JSON.stringify({ name: '@sssb/kit', version: '0.3.0', repository: options.repository ?? REPOSITORY }),
    )
    const stamp = options.stamp === undefined ? `${JSON.stringify({ commit: NEW })}\n` : options.stamp
    if (stamp !== null) write(path.join(kit, 'dist', 'release.json'), stamp)
    if (options.workflow !== null)
        write(path.join(ws, '.github', 'workflows', 'checks.yml'), options.workflow ?? WORKFLOW)
    if (options.settings !== null) write(path.join(ws, '.claude', 'settings.json'), options.settings ?? settings(OLD))
    return { ws, kit }
}

const WORKFLOW_FILE = '.github/workflows/checks.yml'
const SETTINGS_FILE = '.claude/settings.json'

/** What doctor's pin report says of the files the workspace holds now. */
function doctorsReport(ws: string) {
    return pinReport({
        inRepo: false,
        version: '0.3.0',
        stamp: `${JSON.stringify({ commit: NEW })}\n`,
        repository: 'safeinsights/sssb',
        workflows: [{ file: WORKFLOW_FILE, text: read(ws, WORKFLOW_FILE) }],
        settings: { file: SETTINGS_FILE, text: read(ws, SETTINGS_FILE) },
    })
}

describe('sssb pin: raising both pins', () => {
    it('writes the kit’s release commit into the workflow and the marketplace, and says where, from which commit', () => {
        const { ws } = workspace('raise')
        const out = sssb(ws, ['pin'])
        expect(out.stderr).toBe('')
        expect(out.status).toBe(0)
        expect(out.stdout).toContain(`sssb pin: @sssb/kit 0.3.0, release commit ${NEW}`)
        expect(out.stdout).toContain(
            `.github/workflows/checks.yml:6 (.github/workflows/app-checks.yml): ${OLD} -> ${NEW}`,
        )
        expect(out.stdout).toContain(`.claude/settings.json (marketplace sssb): ${OLD} -> ${NEW}`)
        expect(out.stdout).toContain(`Raised 2 pin(s) to ${NEW}`)
        // What each person runs next, in the form that moves a marketplace still registered at the old commit
        // (safeinsights/sssb#1278), with the commit filled in.
        expect(out.stdout).toContain(
            [
                `  claude plugin marketplace add 'safeinsights/sssb#${NEW}' --scope project`,
                '  claude plugin marketplace update sssb',
                '  claude plugin update sssb@sssb --scope project',
            ].join('\n'),
        )
        expect(out.stdout).toContain('a user-scope install is one copy for every workspace on this machine')
        expect(out.stdout).toContain('`--scope user`')
        expect(out.stdout).toContain('Where `claude plugin marketplace add` is refused')
        // Nothing else in either file moves: the other workflow's `uses:`, the formatting, the inline array. The
        // comment that names the version moves with the pin, so it does not name the release the pin has left.
        expect(read(ws, WORKFLOW_FILE)).toBe(
            WORKFLOW.replace(OLD, NEW).replace('@sssb/create 0.2.0', '@sssb/create 0.3.0'),
        )
        expect(read(ws, SETTINGS_FILE)).toBe(settings(OLD).replace(OLD, NEW))
    })

    it('leaves `sssb doctor`’s pin report with nothing to say, where it had two pins to name', () => {
        const { ws } = workspace('doctor')
        const before = doctorsReport(ws)
        expect(before.status).toBe('report')
        expect(before.title).toContain('2 pin(s) differ')
        expect(sssb(ws, ['pin']).status).toBe(0)
        const after = doctorsReport(ws)
        expect(after.status).toBe('ok')
        expect(after.title).toContain(`release commit ${NEW}`)
    })

    it('is a no-op when both pins are already the commit: the files are not rewritten, and it says so', () => {
        const { ws } = workspace('idempotent')
        expect(sssb(ws, ['pin']).status).toBe(0)
        const files = [read(ws, WORKFLOW_FILE), read(ws, SETTINGS_FILE)]
        // a file the run rewrites, even to the same bytes, gets a new modification time
        const past = new Date('2020-01-01T00:00:00Z')
        for (const file of [WORKFLOW_FILE, SETTINGS_FILE]) utimesSync(path.join(ws, file), past, past)
        const again = sssb(ws, ['pin'])
        expect(again.status).toBe(0)
        expect(again.stdout).toContain(
            `.github/workflows/checks.yml:6 (.github/workflows/app-checks.yml): already ${NEW}`,
        )
        expect(again.stdout).toContain(`.claude/settings.json (marketplace sssb): already ${NEW}`)
        expect(again.stdout).toContain('Every pin was already the release commit: nothing changed.')
        expect(again.stdout).not.toContain('Raised')
        expect([read(ws, WORKFLOW_FILE), read(ws, SETTINGS_FILE)]).toEqual(files)
        for (const file of [WORKFLOW_FILE, SETTINGS_FILE])
            expect(statSync(path.join(ws, file)).mtimeMs, `${file} was rewritten`).toBe(past.getTime())
    })

    it('raises the one that is behind and leaves the one that is current', () => {
        const { ws } = workspace('one-behind', { settings: settings(NEW) })
        const out = sssb(ws, ['pin'])
        expect(out.stdout).toContain(`.claude/settings.json (marketplace sssb): already ${NEW}`)
        expect(out.stdout).toContain(`checks.yml:6 (.github/workflows/app-checks.yml): ${OLD} -> ${NEW}`)
        expect(out.stdout).toContain(`Raised 1 pin(s)`)
        expect(read(ws, SETTINGS_FILE)).toBe(settings(NEW))
    })

    it('replaces a tag or a branch, which is no commit, and every workflow file that calls SSSB’s', () => {
        const { ws } = workspace('tag', {
            workflow: WORKFLOW.replace(OLD, 'v0.2.0').replace('@sssb/create 0.2.0', 'v0.2.0'),
        })
        write(
            path.join(ws, '.github', 'workflows', 'more.yaml'),
            'jobs:\n    more:\n        uses: "SafeInsights/SSSB/.github/workflows/app-checks.yml@main"\n',
        )
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain(`checks.yml:6 (.github/workflows/app-checks.yml): v0.2.0 -> ${NEW}`)
        expect(out.stdout).toContain(`more.yaml:3 (.github/workflows/app-checks.yml): main -> ${NEW}`)
        expect(read(ws, WORKFLOW_FILE)).toContain(`app-checks.yml@${NEW} # v0.3.0\n`)
        expect(read(ws, '.github/workflows/more.yaml')).toBe(
            `jobs:\n    more:\n        uses: "SafeInsights/SSSB/.github/workflows/app-checks.yml@${NEW}"\n`,
        )
    })

    it('leaves a comment of the adopter’s own alone', () => {
        const { ws } = workspace('comment', {
            workflow: WORKFLOW.replace('# @sssb/create 0.2.0', '# bumped by hand, see #12'),
        })
        expect(sssb(ws, ['pin']).status).toBe(0)
        expect(read(ws, WORKFLOW_FILE)).toContain(`app-checks.yml@${NEW} # bumped by hand, see #12\n`)
    })

    it('says when only the version in a comment was behind, and moves it', () => {
        const { ws } = workspace('comment-only', { workflow: WORKFLOW.replace(OLD, NEW) })
        const out = sssb(ws, ['pin'])
        expect(out.stdout).toContain(`already ${NEW}; the version in its comment is now 0.3.0`)
        expect(read(ws, WORKFLOW_FILE)).toContain(`@${NEW} # @sssb/create 0.3.0\n`)
    })

    it('adds the `ref` a marketplace that follows the default branch does not have, as its own formatting writes one', () => {
        const { ws } = workspace('no-ref', { settings: settings(null) })
        const out = sssb(ws, ['pin'])
        expect(out.stdout).toContain('.claude/settings.json (marketplace sssb): no ref ->')
        expect(read(ws, SETTINGS_FILE)).toBe(settings(NEW))
        expect(doctorsReport(ws).status).toBe('ok')

        const inline = workspace('no-ref-inline', {
            settings: '{"extraKnownMarketplaces":{"sssb":{"source":{"source":"github","repo":"safeinsights/sssb"}}}}',
        })
        expect(sssb(inline.ws, ['pin']).status).toBe(0)
        expect(JSON.parse(read(inline.ws, SETTINGS_FILE))).toEqual({
            extraKnownMarketplaces: { sssb: { source: { source: 'github', repo: 'safeinsights/sssb', ref: NEW } } },
        })
    })

    // A bad merge's shape: `raiseMarketplacePins` edits each property, and the JSON the advice reads keeps the last one.
    it.each([
        ['null', 'null'],
        ['empty', '{}'],
        ['another repository’s', '{"source":{"source":"github","repo":"other/x"}}'],
    ])('does not crash, or name another repository, where the marketplace’s last key is %s', (name, last) => {
        const mine = `{"source":{"source":"github","repo":"safeinsights/sssb","ref":"${OLD}"}}`
        const { ws } = workspace(`twice-${name.slice(0, 5)}`, {
            settings: `{"extraKnownMarketplaces":{"sssb":${mine},"sssb":${last}},"enabledPlugins":null}`,
        })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).not.toContain('claude plugin marketplace add')
        expect(out.stdout).not.toContain('other/x')
    })

    it('raises a marketplace declared as a git source, and every one from SSSB’s repository, and no other', () => {
        const { ws } = workspace('git-source', {
            settings: JSON.stringify({
                extraKnownMarketplaces: {
                    mine: { source: { source: 'github', repo: 'me/market', ref: OLD } },
                    sssb: { source: { source: 'github', repo: 'safeinsights/sssb', ref: OLD } },
                    fork: { source: { source: 'git', url: 'https://github.com/safeinsights/sssb.git', ref: OLD } },
                },
            }),
        })
        expect(sssb(ws, ['pin']).stdout).toContain('Raised 3 pin(s)')
        const { extraKnownMarketplaces } = JSON.parse(read(ws, SETTINGS_FILE))
        expect(extraKnownMarketplaces.mine.source.ref).toBe(OLD)
        expect(extraKnownMarketplaces.sssb.source.ref).toBe(NEW)
        expect(extraKnownMarketplaces.fork.source.ref).toBe(NEW)
    })

    it('raises the workflow alone, and says why, for a workspace whose people do not use Claude Code', () => {
        const { ws } = workspace('no-settings', { settings: null })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain('no .claude/settings.json: no plugin marketplace pin to raise')
        expect(read(ws, WORKFLOW_FILE)).toContain(`@${NEW}`)
    })

    it('finds the app from the app’s directory and from --app at the workspace root (the plain root is the other tests’ cwd)', () => {
        const { ws } = workspace('where')
        expect(sssb(path.join(ws, 'apps', 'web'), ['pin']).status).toBe(0)
        write(path.join(ws, WORKFLOW_FILE), WORKFLOW)
        expect(sssb(ws, ['pin', '--app', 'apps/web']).status).toBe(0)
        expect(read(ws, WORKFLOW_FILE)).toContain(`@${NEW}`)
    })
})

describe('sssb pin: refusing, and writing nothing', () => {
    function refused(ws: string, args: string[] = ['pin']) {
        const files = [read(ws, WORKFLOW_FILE), read(ws, SETTINGS_FILE)]
        const out = sssb(ws, args)
        expect(out.status, out.stdout).toBe(1)
        expect(out.stdout).not.toContain('Raised')
        expect([read(ws, WORKFLOW_FILE), read(ws, SETTINGS_FILE)], 'a refused run wrote a file').toEqual(files)
        return out.stderr
    }

    it('refuses a kit with no release stamp (packed by hand), naming what is missing', () => {
        const { ws } = workspace('no-stamp', { stamp: null })
        const message = refused(ws)
        expect(message).toContain('@sssb/kit 0.3.0 carries no release stamp (dist/release.json)')
        expect(message).toContain('no release commit to pin SSSB to. Nothing was changed')
    })

    it('refuses a stamp that names no commit', () => {
        for (const stamp of ['{}', '{"commit":"v0.3.0"}', '{"commit":"abc"}', 'not json']) {
            const { ws } = workspace('bad-stamp', { stamp })
            expect(refused(ws), stamp).toContain('has a release stamp (dist/release.json) that names no commit')
        }
    })

    it('refuses SSSB’s own repository, where the kit is source, even with a stamp a pack left behind', () => {
        const { ws } = workspace('in-repo')
        // an app whose `@sssb/kit` is the workspace's own package, linked as `workspace:*` installs it
        const own = path.join(ws, 'packages', 'kit')
        write(
            path.join(own, 'package.json'),
            JSON.stringify({ name: '@sssb/kit', version: '0.3.0', repository: REPOSITORY }),
        )
        write(path.join(own, 'dist', 'release.json'), `${JSON.stringify({ commit: NEW })}\n`)
        write(path.join(ws, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n  - 'packages/*'\n")
        write(path.join(ws, 'apps', 'api', 'package.json'), JSON.stringify({ name: 'api' }))
        mkdirSync(path.join(ws, 'apps', 'api', 'node_modules', '@sssb'), { recursive: true })
        symlinkSync(own, path.join(ws, 'apps', 'api', 'node_modules', '@sssb', 'kit'), 'dir')
        const message = refused(ws, ['pin', '--app', 'apps/api'])
        expect(message).toContain("is this workspace's own source, which carries no release stamp")
        expect(message).toContain('Nothing was changed')
    })

    it('refuses a kit whose package.json names no GitHub repository', () => {
        const { ws } = workspace('no-repo', { repository: 'https://example.com/x.git' })
        expect(refused(ws)).toContain(
            "package.json names no GitHub repository, so this cannot tell which pins are SSSB's",
        )
    })

    it('refuses when no workflow calls SSSB’s reusable workflow, and does not raise the marketplace either', () => {
        const { ws } = workspace('no-workflow', {
            workflow: 'jobs:\n    x:\n        uses: other/repo/.github/workflows/a.yml@main\n',
        })
        const message = refused(ws)
        expect(message).toContain('no workflow under .github/workflows calls a reusable workflow of safeinsights/sssb')
        expect(message).toContain('not raising any pin')
    })

    it('refuses when there is no workflow directory at all', () => {
        const { ws } = workspace('no-dir', { workflow: null })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(1)
        expect(out.stderr).toContain('no workflow under .github/workflows calls a reusable workflow')
        expect(read(ws, SETTINGS_FILE)).toBe(settings(OLD))
    })

    it('refuses settings that are not JSON, and does not raise the workflow either', () => {
        const { ws } = workspace('bad-json', { settings: '{ "extraKnownMarketplaces": ' })
        expect(refused(ws)).toMatch(/\.claude\/settings\.json is not JSON this command can read/)
    })

    it('refuses settings with no marketplace from SSSB’s repository, as when it is another one’s', () => {
        for (const text of [
            '{}',
            '[]',
            '{"extraKnownMarketplaces":{}}',
            '{"extraKnownMarketplaces":{"x":{"source":{"source":"github","repo":"me/market","ref":"main"}}}}',
            '{"extraKnownMarketplaces":{"x":{"source":{"source":"directory","path":"."}}}}',
            '{"extraKnownMarketplaces":{"x":"safeinsights/sssb"}}',
        ]) {
            const { ws } = workspace('other-market', { settings: text })
            expect(refused(ws), text).toContain(
                '.claude/settings.json declares no marketplace from safeinsights/sssb: there is no plugin pin to raise',
            )
        }
    })

    it('refuses a `ref` that is not a string', () => {
        const { ws } = workspace('ref-number', {
            settings:
                '{"extraKnownMarketplaces":{"sssb":{"source":{"source":"github","repo":"safeinsights/sssb","ref":7}}}}',
        })
        expect(refused(ws)).toContain('its `ref` is not a string, so it is not a pin')
    })

    it('refuses an argument it does not take', () => {
        const { ws } = workspace('args')
        expect(refused(ws, ['pin', '--force'])).toContain('unknown argument --force')
    })
})

describe('sssb pin: files as they are found', () => {
    const source = (extra: string) =>
        `{"extraKnownMarketplaces":{"sssb":{"source":{"source":"github","repo":"safeinsights/sssb"${extra}}}},"enabledPlugins":{"sssb@sssb":true}}`

    it('raises the `ref` JSON.parse reads when a key repeats, as doctor and Claude Code read it', () => {
        const { ws } = workspace('dup-keys', { settings: source(`,"ref":"${OLD}","ref":"${'b'.repeat(40)}"`) })
        expect(sssb(ws, ['pin']).status).toBe(0)
        expect(JSON.parse(read(ws, SETTINGS_FILE)).extraKnownMarketplaces.sssb.source.ref).toBe(NEW)
        expect(doctorsReport(ws).status).toBe('ok')
    })

    it('adds a missing `ref` to a CRLF settings file with CRLF, so its endings stay one kind', () => {
        const crlf = settings(null).replaceAll('\n', '\r\n')
        const { ws } = workspace('crlf', { settings: crlf })
        expect(sssb(ws, ['pin']).status).toBe(0)
        const after = read(ws, SETTINGS_FILE)
        expect(after).toBe(settings(NEW).replaceAll('\n', '\r\n'))
        expect(after.replaceAll('\r\n', '')).not.toContain('\n')
    })

    it('moves the version comment of a quoted `uses:` line too', () => {
        const quoted = WORKFLOW.replace(
            `app-checks.yml@${OLD} # @sssb/create 0.2.0`,
            `app-checks.yml@${OLD}" # @sssb/create 0.2.0`,
        ).replace('uses: safeinsights', 'uses: "safeinsights')
        const { ws } = workspace('quoted', { workflow: quoted })
        expect(sssb(ws, ['pin']).status).toBe(0)
        expect(read(ws, WORKFLOW_FILE)).toContain(`@${NEW}" # @sssb/create 0.3.0\n`)
    })
})

describe('planPins', () => {
    const input = {
        commit: NEW,
        version: '0.3.0',
        repository: 'safeinsights/sssb',
        workflows: [{ file: WORKFLOW_FILE, text: WORKFLOW }],
        settings: { file: SETTINGS_FILE, text: settings(OLD) },
    }

    it('plans every file that holds a pin and nothing else, reading and writing no file', () => {
        const plan = planPins(input)
        expect(plan.refusals).toEqual([])
        expect(plan.files.map((f) => f.file)).toEqual([WORKFLOW_FILE, SETTINGS_FILE])
        expect(plan.files.flatMap((f) => f.changes.map((c) => [c.from, c.to]))).toEqual([
            [OLD, NEW],
            [OLD, NEW],
        ])
    })

    it('is a fixed point: planning over its own result changes no text', () => {
        const once = planPins(input)
        const again = planPins({
            ...input,
            workflows: [{ file: WORKFLOW_FILE, text: once.files[0]!.text }],
            settings: { file: SETTINGS_FILE, text: once.files[1]!.text },
        })
        expect(again.files.map((f) => f.text)).toEqual(once.files.map((f) => f.text))
    })

    it('keeps a CRLF workflow’s line endings', () => {
        const crlf = WORKFLOW.replaceAll('\n', '\r\n')
        const plan = planPins({ ...input, workflows: [{ file: WORKFLOW_FILE, text: crlf }] })
        expect(plan.files[0]!.text).toBe(crlf.replace(OLD, NEW).replace('0.2.0', '0.3.0'))
    })

    it('returns a refusal for the settings beside the workflow’s plan, which the caller (the CLI) drops unwritten', () => {
        const plan = planPins({ ...input, settings: { file: SETTINGS_FILE, text: '{}' } })
        expect(plan.refusals).toHaveLength(1)
        expect(plan.files.map((f) => f.file)).toEqual([WORKFLOW_FILE])
    })
})

/**
 * The generated secret-scan job's check step, as far as the floor goes, at `floor`: with script lines that name the
 * variable as the generated step's do (reading it, and in its messages), which declare no floor.
 */
const floorStep = (floor: string, quote = '') =>
    [
        '    secret-scan:',
        '        runs-on: ubuntu-latest',
        '        steps:',
        '            - name: gitleaks allowlist check (sssb check-gitleaks)',
        '              env:',
        `                  SSSB_TOOLS_FLOOR: ${quote}${floor}${quote}`,
        '              run: |',
        '                  if ! [[ "$SSSB_TOOLS_FLOOR" =~ ^[0-9]{1,9}$ ]]; then',
        '                      echo "SSSB_TOOLS_FLOOR is not a version (x.y.z): $SSSB_TOOLS_FLOOR" >&2',
        '                  fi',
        '                  IFS=. read -r floor_major floor_minor floor_patch <<< "${SSSB_TOOLS_FLOOR}"',
        '                  echo "below the floor, $SSSB_TOOLS_FLOOR: raise the range to $SSSB_TOOLS_FLOOR or later" >&2',
        '                  node "$RUNNER_TEMP/package/bin/sssb.js" check-gitleaks ./gitleaks',
        '',
    ].join('\n')

describe("sssb pin: the secret scan's @sssb/tools floor (safeinsights/sssb#1114)", () => {
    it('raises SSSB_TOOLS_FLOOR to the lower bound of the root’s @sssb/tools range, beside the pins', () => {
        const { ws } = workspace('floor', { workflow: WORKFLOW + floorStep('0.2.0'), tools: '^0.3.1' })
        const out = sssb(ws, ['pin'])
        expect(out.stderr).toBe('')
        expect(out.status).toBe(0)
        expect(out.stdout).toContain(
            ".github/workflows/checks.yml:16 (SSSB_TOOLS_FLOOR (the secret scan's @sssb/tools floor)): 0.2.0 -> 0.3.1",
        )
        expect(out.stdout).toContain("Raised the secret scan's floor to @sssb/tools 0.3.1")
        expect(out.stdout).toContain(`Raised 2 pin(s) to ${NEW}`)
        // The script's own lines name the variable and declare nothing.
        expect(out.stdout).not.toContain('cannot edit')
        expect(read(ws, WORKFLOW_FILE)).toBe(
            (WORKFLOW + floorStep('0.3.1')).replace(OLD, NEW).replace('@sssb/create 0.2.0', '@sssb/create 0.3.0'),
        )
        // And again: nothing moves.
        const again = sssb(ws, ['pin'])
        expect(again.stdout).toContain('@sssb/tools floor)): already 0.3.1')
        expect(again.stdout).toContain('nothing changed')
    })

    it('raises the floor alone, and says so, where the pins are already the commit', () => {
        const { ws } = workspace('floor-alone', {
            workflow: WORKFLOW.replace(OLD, NEW).replace('0.2.0', '0.3.0') + floorStep('0.2.0', "'"),
            settings: settings(NEW),
            tools: '~0.3.0',
        })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain('0.2.0 -> 0.3.0')
        expect(out.stdout).toContain(
            'Every pin was already the release commit. Review the diff, then commit it with the package versions.',
        )
        expect(out.stdout).not.toContain('nothing changed')
        expect(read(ws, WORKFLOW_FILE)).toContain("SSSB_TOOLS_FLOOR: '0.3.0'")
    })

    it('reports a floor at the bound written with leading zeros as already there, and edits nothing', () => {
        const workflow = WORKFLOW.replace(OLD, NEW).replace('0.2.0', '0.3.0') + floorStep('0.03.0')
        const { ws } = workspace('floor-zeros', { workflow, settings: settings(NEW), tools: '^0.3.0' })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain('@sssb/tools floor)): already 0.03.0')
        expect(out.stdout).not.toContain("Raised the secret scan's floor")
        expect(out.stdout).toContain('nothing changed')
        expect(read(ws, WORKFLOW_FILE)).toBe(workflow)
    })

    it('never lowers the floor, and says the scan refuses the range below it', () => {
        const workflow = WORKFLOW + floorStep('0.9.0')
        const { ws } = workspace('floor-above', { workflow, tools: '^0.3.0' })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain(
            "left at 0.9.0, above package.json's @sssb/tools (^0.3.0): a floor is never lowered, and the secret scan " +
                'refuses that range until it is 0.9.0 or later',
        )
        expect(read(ws, WORKFLOW_FILE)).toContain('SSSB_TOOLS_FLOOR: 0.9.0')
    })

    it.each([
        ['a range that is no registry version', 'github:someone/tools'],
        ['no @sssb/tools in the root', undefined],
    ])('leaves the floor for %s, and says why', (_, tools) => {
        const { ws } = workspace('floor-unread', { workflow: WORKFLOW + floorStep('0.2.0'), tools })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain('left at 0.2.0')
        expect(out.stdout).toContain('is not a registry version')
        expect(read(ws, WORKFLOW_FILE)).toContain('SSSB_TOOLS_FLOOR: 0.2.0')
    })

    it('says a check-gitleaks step with no floor in its env needs one, though its script names the variable', () => {
        const before = WORKFLOW + floorStep('0.2.0').replace(/ {14}env:\n.*\n/, '')
        expect(before).not.toContain('env:')
        expect(before).toContain('$SSSB_TOOLS_FLOOR')
        const { ws } = workspace('floor-missing', { workflow: before, tools: '^0.3.0' })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain('no SSSB_TOOLS_FLOOR')
        expect(out.stdout).toContain('replace that step')
        expect(out.stdout).toContain('an env alone checks nothing')
    })

    it.each([
        ['a flow map', '{ SSSB_TOOLS_FLOOR: 0.2.0 }'],
        ['a space before the colon', 'SSSB_TOOLS_FLOOR : 0.2.0'],
        ['a placeholder', 'SSSB_TOOLS_FLOOR: 0.x.y'],
    ])('says it cannot edit a floor line written as %s, rather than that there is none', (_, line) => {
        const workflow = WORKFLOW + floorStep('0.2.0').replace('SSSB_TOOLS_FLOOR: 0.2.0', line)
        const { ws } = workspace('floor-odd', { workflow, tools: '^0.3.0' })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain('line this command cannot edit')
        expect(out.stdout).not.toContain('no SSSB_TOOLS_FLOOR')
        expect(read(ws, WORKFLOW_FILE)).toContain(line)
    })

    it('reads a range with leading zeros as npm does, and a part of ten digits as no version', () => {
        const plan = (toolsSpec: string) =>
            planPins({
                commit: NEW,
                version: '0.3.0',
                repository: 'safeinsights/sssb',
                workflows: [{ file: WORKFLOW_FILE, text: WORKFLOW + floorStep('0.2.0') }],
                settings: null,
                toolsSpec,
            })
        expect(plan('^0.003.01').files[0]!.text).toContain('SSSB_TOOLS_FLOOR: 0.3.1\n')
        // At the floor already, written another way: no change to report.
        const same = plan('^0.02.0').files[0]!.changes.filter((c) => c.floor)
        expect(same).toEqual([expect.objectContaining({ from: '0.2.0', to: '0.2.0' })])
        expect(plan('^0.2.0').files[0]!.text).toBe(plan('^0.02.0').files[0]!.text)
        const long = plan('^0.1234567890.0')
        expect(long.notes.join('\n')).toContain('is not a registry version')
    })

    it('keeps a CRLF workflow’s line endings and a trailing comment', () => {
        const crlf = (WORKFLOW + floorStep('0.2.0'))
            .replace('SSSB_TOOLS_FLOOR: 0.2.0\n', 'SSSB_TOOLS_FLOOR: 0.2.0 # ours\n')
            .replaceAll('\n', '\r\n')
        const plan = planPins({
            commit: NEW,
            version: '0.3.0',
            repository: 'safeinsights/sssb',
            workflows: [{ file: WORKFLOW_FILE, text: crlf }],
            settings: null,
            toolsSpec: '0.3.0',
        })
        expect(plan.refusals).toEqual([])
        expect(plan.files[0]!.text).toContain('SSSB_TOOLS_FLOOR: 0.3.0 # ours\r\n')
        expect(plan.files[0]!.text.split('\r\n').length).toBe(crlf.split('\r\n').length)
    })

    it('still refuses a workspace whose only workflow change would be the floor: no workflow pins SSSB', () => {
        const { ws } = workspace('floor-no-pin', { workflow: `jobs:\n${floorStep('0.2.0')}`, tools: '^0.3.0' })
        const out = sssb(ws, ['pin'])
        expect(out.status).not.toBe(0)
        expect(out.stderr).toContain('no workflow under .github/workflows calls a reusable workflow')
        expect(read(ws, WORKFLOW_FILE)).toBe(`jobs:\n${floorStep('0.2.0')}`)
    })
})

/** What is a pin or a floor is read from the parsed YAML (safeinsights/sssb#1326). */
describe('sssb pin: the text of a script, a comment or a file’s own names', () => {
    /** A step whose script writes both a floor line and a call of SSSB, which are neither. */
    const HEREDOC = [
        '    notes:',
        '        runs-on: ubuntu-latest',
        '        steps:',
        '            - run: |',
        "                  cat > notes.yml <<'END'",
        '                  SSSB_TOOLS_FLOOR: 0.1.0',
        `                  uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD}`,
        '                  END',
        '',
    ].join('\n')

    const input = {
        commit: NEW,
        version: '0.3.0',
        repository: 'safeinsights/sssb',
        settings: null,
        toolsSpec: '^0.3.0',
    }

    it('takes neither for a pin, raising only the job’s `uses:` and the `env`’s floor', () => {
        const workflow = WORKFLOW + HEREDOC + floorStep('0.2.0')
        const plan = planPins({ ...input, workflows: [{ file: WORKFLOW_FILE, text: workflow }] })
        expect(plan.refusals).toEqual([])
        expect(plan.files[0]!.changes.map((change) => change.line)).toEqual([24, 6])
        expect(plan.files[0]!.text).toContain('                  SSSB_TOOLS_FLOOR: 0.1.0\n')
        expect(plan.files[0]!.text).toContain(
            `                  uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD}\n`,
        )
        const report = pinReport({
            inRepo: false,
            version: '0.3.0',
            stamp: `${JSON.stringify({ commit: NEW })}\n`,
            repository: 'safeinsights/sssb',
            workflows: [{ file: WORKFLOW_FILE, text: plan.files[0]!.text }],
            settings: { file: SETTINGS_FILE, text: settings(NEW) },
        })
        expect(report.status).toBe('ok')
    })

    it('reads a floor in a workflow’s and a job’s env, and in one shared by an anchor', () => {
        const workflow = [
            'env: &shared',
            '    SSSB_TOOLS_FLOOR: 0.1.0',
            'jobs:',
            '    sssb:',
            `        uses: safeinsights/sssb/.github/workflows/app-checks.yml@${NEW}`,
            '    scan:',
            '        env:',
            '            SSSB_TOOLS_FLOOR: 0.2.0',
            '        steps:',
            '            - env: *shared',
            '              run: echo hi',
            '',
        ].join('\n')
        const plan = planPins({ ...input, workflows: [{ file: WORKFLOW_FILE, text: workflow }] })
        expect(plan.files[0]!.changes.filter((c) => c.floor).map((c) => c.line)).toEqual([2, 8])
    })

    it('raises a call that a second job names by an alias once, and a floor in a container’s env', () => {
        const workflow = [
            'jobs:',
            '    sssb: &call',
            `        uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD}`,
            '    again: *call',
            '    scan:',
            '        container:',
            '            env:',
            '                SSSB_TOOLS_FLOOR: 0.2.0',
            '        steps:',
            '            - run: \'[ -n "$SSSB_TOOLS_FLOOR" ] && sssb check-gitleaks ./gitleaks\'',
            '',
        ].join('\n')
        const plan = planPins({ ...input, workflows: [{ file: WORKFLOW_FILE, text: workflow }] })
        expect(plan.refusals).toEqual([])
        expect(plan.notes.filter((note) => note.includes('check-gitleaks'))).toEqual([])
        expect(plan.files[0]!.changes.map((change) => change.line)).toEqual([8, 3])
    })

    it.each([
        ['a comment with no `#`', `uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD} v0.2.0`],
        ['a space inside its quotes', `uses: 'safeinsights/sssb/.github/workflows/app-checks.yml@${OLD} '`],
    ])('refuses a call with %s, rather than leave it behind unsaid', (_, line) => {
        const workflows = [{ file: WORKFLOW_FILE, text: `jobs:\n    sssb:\n        ${line}\n` }]
        const plan = planPins({ ...input, workflows })
        expect(plan.refusals).toEqual([expect.stringContaining(`${WORKFLOW_FILE}:3: the call of safeinsights/sssb`)])
    })

    it('refuses a call written on a line it cannot edit, rather than leave it behind unsaid', () => {
        const flow = `jobs:\n    sssb: { uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD} }\n`
        const plan = planPins({ ...input, workflows: [{ file: WORKFLOW_FILE, text: flow }] })
        expect(plan.refusals).toEqual([expect.stringContaining(`${WORKFLOW_FILE}:2: the call of safeinsights/sssb`)])
        expect(plan.files).toEqual([])
    })

    it('takes a call it cannot edit for no refusal where it is on the commit already', () => {
        const flow = WORKFLOW + `    flow: { uses: safeinsights/sssb/.github/workflows/app-checks.yml@${NEW} }\n`
        const plan = planPins({ ...input, workflows: [{ file: WORKFLOW_FILE, text: flow }] })
        expect(plan.refusals).toEqual([])
        expect(plan.files[0]!.changes.map((change) => change.from)).toEqual([OLD, NEW])
        expect(plan.files[0]!.text).toBe(flow.replace(OLD, NEW).replace('0.2.0', '0.3.0'))
    })

    it('refuses a file that holds a pin and is not YAML', () => {
        const broken = `jobs: [\n    uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD}\n`
        const plan = planPins({ ...input, workflows: [{ file: WORKFLOW_FILE, text: broken }] })
        expect(plan.refusals).toEqual([expect.stringContaining('is not YAML this command can read')])
    })

    // safeinsights/sssb#1362: `pin` and both of doctor's readers say why, and on which line.
    it('names the line of the key a workflow file repeats, in pin and in doctor', () => {
        const twice = `jobs:\n    sssb:\n        uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD}\n        uses: safeinsights/sssb/.github/workflows/app-checks.yml@${OLD}\n    secret-scan:\n        steps:\n            - run: sssb check-gitleaks\n`
        const workflows = [{ file: WORKFLOW_FILE, text: twice }]
        const why = ': Map keys must be unique at line 4, column 9'
        const plan = planPins({ ...input, workflows })
        expect(plan.refusals).toEqual([`${WORKFLOW_FILE} holds a pin and is not YAML this command can read${why}`])
        expect(plan.notes).toContainEqual(expect.stringContaining(`was not looked for${why}`))
        const pins = pinReport({
            inRepo: false,
            version: '0.3.0',
            stamp: null,
            repository: 'safeinsights/sssb',
            workflows,
            settings: null,
        })
        expect(pins.lines).toContain(`${WORKFLOW_FILE} is not YAML doctor can read, so its pin was not checked${why}`)
        expect(JSON.stringify(secretScanFloorReport(workflows, '^0.3.1'))).toContain(
            `${WORKFLOW_FILE}: not YAML doctor can read${why}`,
        )
    })

    it('prints no control character of a workflow’s old ref or a marketplace’s name (#1326)', () => {
        const name = 'ss\u001bsb'
        const { ws } = workspace('control', {
            workflow: WORKFLOW.replace(OLD, 'v\u0007x'),
            settings: settings(OLD)
                .replaceAll('"sssb": {', `${JSON.stringify(name)}: {`)
                .replace('@sssb"', `@${name.replace('\u001b', '\\u001b')}"`),
        })
        const out = sssb(ws, ['pin'])
        expect(out.status).toBe(0)
        expect(out.stdout).toContain('marketplace ss?sb')
        expect(out.stdout.replaceAll('\n', '')).not.toMatch(/\p{Cc}/u)
    })

    it('says of each job that runs the check with no floor what doctor says (safeinsights/sssb#1288)', () => {
        const unfloored = [
            'jobs:',
            '    sssb:',
            `        uses: safeinsights/sssb/.github/workflows/app-checks.yml@${NEW}`,
            '    scan:',
            '        steps:',
            '            - run: sssb check-gitleaks ./gitleaks',
            '    floored:',
            '        steps:',
            '            - env:',
            '                  SSSB_TOOLS_FLOOR: 0.3.0',
            '              run: |',
            '                  [ -n "$SSSB_TOOLS_FLOOR" ]',
            '                  sssb check-gitleaks ./gitleaks',
            '    shape:',
            '        steps:',
            '            - run: sssb check-gitleaks --no-scan',
            '    remark:',
            '        steps:',
            '            - env:',
            '                  SSSB_TOOLS_FLOOR: 0.3.0',
            '              run: sssb check-gitleaks ./gitleaks # held by $SSSB_TOOLS_FLOOR',
            '',
        ].join('\n')
        const workflows = [{ file: WORKFLOW_FILE, text: unfloored }]
        const plan = planPins({ ...input, workflows })
        const doctor = secretScanFloorReport(workflows, '^0.3.0')[0]!.lines
        expect(plan.notes.filter((note) => note.includes('check-gitleaks'))).toEqual(
            doctor.filter((line) => line.includes('check-gitleaks')),
        )
        expect(plan.notes.map((note) => /\(job (\w+)\)/.exec(note)?.[1]).filter(Boolean)).toEqual(['scan', 'remark'])
    })
})
