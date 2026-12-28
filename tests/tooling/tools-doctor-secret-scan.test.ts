import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { secretScanBranchReport, secretScanFloorReport } from '../../packages/tools/src/commands/doctor-secret-scan.js'

/**
 * `sssb doctor`'s comparison of the secret scan's `PUSH_BRANCHES` with the workflow's `on.push.branches`
 * (safeinsights/sssb#1128): a report, never a failure, and `ok` only where both lists were read.
 */

const FILE = '.github/workflows/checks.yml'

function workflow(on: string, pushBranches: string | null = 'main', env = '') {
    return [
        on,
        env,
        'jobs:',
        '    secret-scan:',
        '        runs-on: ubuntu-latest',
        '        steps:',
        '            - name: gitleaks',
        '              env:',
        '                  EVENT_NAME: ${{ github.event_name }}',
        ...(pushBranches === null ? [] : [`                  PUSH_BRANCHES: ${pushBranches}`]),
        '              run: bash .github/scripts/secret-scan-range.sh',
        '',
    ].join('\n')
}

const push = (filter: string) => ['on:', '    pull_request:', '    push:', `        ${filter}`].join('\n')

const judge = (text: string) => secretScanBranchReport([{ file: FILE, text }])

/** The one result, its status and everything it says. */
function said(text: string) {
    const results = judge(text)
    expect(results).toHaveLength(1)
    const [result] = results
    return { status: result!.status, text: [result!.title, ...result!.lines].join('\n') }
}

describe('secretScanBranchReport', () => {
    it.each([
        ['the generated shape', push('branches: [main]'), 'main'],
        ['patterns, in another order', push("branches: [main, integration, 'int-*']"), 'int-* main integration'],
        ['a block list with comments', push('branches: # ours\n            - main\n            - trunk'), 'main trunk'],
        ['one name, not a list', push('branches: main'), 'main'],
        ['a quoted value', push('branches: [main]'), "'main'"],
    ])('agrees on %s', (_, on, value) => {
        expect(said(workflow(on, value))).toEqual({
            status: 'ok',
            text: `secret scan: PUSH_BRANCHES agrees with the push trigger (${FILE})`,
        })
    })

    it('reports a branch named in PUSH_BRANCHES and not in the trigger, whose pushes go unscanned', () => {
        const result = said(workflow(push('branches: [main]'), 'main trunk'))
        expect(result.status).toBe('report')
        expect(result.text).toContain('PUSH_BRANCHES does not repeat on.push.branches')
        expect(result.text).toContain('PUSH_BRANCHES names trunk, which on.push.branches does not')
        expect(result.text).not.toContain('which PUSH_BRANCHES does not')
    })

    it('reports a branch the trigger names and PUSH_BRANCHES does not', () => {
        const result = said(workflow(push('branches: [main, trunk]'), 'main'))
        expect(result.status).toBe('report')
        expect(result.text).toContain('on.push.branches names trunk, which PUSH_BRANCHES does not')
    })

    it('compares names exactly: a pattern in the trigger does not stand for a name it matches', () => {
        const result = said(workflow(push("branches: ['rel-*']"), 'rel-1'))
        expect(result.text).toContain('PUSH_BRANCHES names rel-1, which on.push.branches does not')
    })

    it('reads only the first line of a block value, as the script does', () => {
        const result = said(
            workflow(push('branches: [main, trunk]'), '|\n                      main\n                      trunk'),
        )
        expect(result.status).toBe('report')
        expect(result.text).toContain('has a second line')
        expect(result.text).toContain('on.push.branches names trunk, which PUSH_BRANCHES does not')
    })

    it.each([
        ['a branches list', push('branches: [main]'), ''],
        ['every branch', 'on: push', ''],
        ['every branch, an empty string', 'on: [push, pull_request]', '""'],
        ['no push trigger', 'on: [pull_request]', ''],
    ])('reports an empty PUSH_BRANCHES under %s: the range script fails every pull request on it', (_, on, value) => {
        const result = said(workflow(on, value))
        expect(result.status).toBe('report')
        expect(result.text).toContain("PUSH_BRANCHES's first line names no branch, so every pull request's scan fails")
    })

    it.each([
        ['no push trigger', 'on: [pull_request]'],
        ['a push trigger of tags alone', push("tags: ['v*']")],
    ])('reports %s: no branch push runs the scan', (_, on) => {
        const result = said(workflow(on))
        expect(result.status).toBe('report')
        expect(result.text).toContain('PUSH_BRANCHES names main, but no push to a branch runs this workflow')
    })

    it.each([
        ['on: push', 'on: push'],
        ['a list of events', 'on: [push, pull_request]'],
        ['a bare push key', 'on:\n    push:\n    pull_request:'],
    ])('takes %s as every branch, where no name can go unscanned', (_, on) => {
        expect(said(workflow(on, 'main trunk')).status).toBe('ok')
    })

    it.each([
        ['branches-ignore', push('branches-ignore: [wip]'), 'main', 'on.push uses branches-ignore'],
        ['an exclusion', push("branches: [main, '!ma*']"), 'main', 'excludes with `!`'],
        ['a branches that is no list', push('branches: { a: b }'), 'main', 'not a list of names'],
        ['a push that is no mapping', 'on:\n    push: main', 'main', 'on.push is not a mapping'],
        ['a called workflow', 'on: workflow_call', 'main', 'its caller holds the push trigger'],
        ['an expression', push('branches: [main]'), '${{ vars.BRANCHES }}', 'PUSH_BRANCHES is an expression'],
    ])('says it did not check %s, never ok', (_, on, value, why) => {
        const result = said(workflow(on, value))
        expect(result.status).toBe('report')
        expect(result.text).toContain('not checked')
        expect(result.text).toContain(why)
    })

    it('says it did not check a file that is not YAML', () => {
        const result = said('on: [push\nPUSH_BRANCHES: main\n  - :')
        expect(result.status).toBe('report')
        expect(result.text).toContain('not YAML doctor can read')
    })

    it.each([
        ['assigns', 'run: PUSH_BRANCHES="main trunk" bash'],
        ['reads into', 'run: read -r PUSH_BRANCHES <<< "main trunk"; bash'],
        ['exports', 'run: export PUSH_BRANCHES; bash'],
    ])('says it did not check a script that %s the variable', (_, run) => {
        const result = said(workflow(push('branches: [main]')).replace('run: bash', run))
        expect(result.status).toBe('report')
        expect(result.text).toContain("a step's script names PUSH_BRANCHES")
    })

    it('reads an action’s inline script too', () => {
        const text = workflow(push('branches: [main]')).replace(
            '        steps:',
            "        steps:\n            - uses: actions/github-script@x\n              with:\n                  script: core.exportVariable('PUSH_BRANCHES', 'main trunk')",
        )
        expect(said(text).text).toContain("a step's script names PUSH_BRANCHES")
    })

    it('agrees where a script only reads the variable', () => {
        const text = workflow(push('branches: [main]')).replace(
            'run: bash',
            'run: echo "$PUSH_BRANCHES ${PUSH_BRANCHES}"; bash',
        )
        expect(said(text).status).toBe('ok')
    })

    it.each([
        ['paths-ignore', push("branches: [main]\n        paths-ignore: ['docs/**']"), 'filters by path'],
        ['paths', push("paths: ['src/**']"), 'filters by path'],
    ])('never says ok under an on.push %s filter, where some pushes run no scan', (_, on, why) => {
        const result = said(workflow(on))
        expect(result.status).toBe('report')
        expect(result.text).toContain('not checked')
        expect(result.text).toContain(why)
    })

    it.each([
        [
            'job',
            '        runs-on: ubuntu-latest',
            "        if: github.event_name == 'pull_request'\n        runs-on: ubuntu-latest",
        ],
        [
            'step',
            '            - name: gitleaks',
            "            - if: github.event_name == 'pull_request'\n              name: gitleaks",
        ],
    ])('never says ok where an `if:` can skip the %s', (_, at, conditional) => {
        const result = said(workflow(push('branches: [main]')).replace(at, conditional))
        expect(result.status).toBe('report')
        expect(result.text).toContain('an `if:` can skip')
    })

    it.each(['jobs:\n    secret-scan:\n', '            - name: gitleaks\n'])(
        'never says ok where the value is the workflow’s and an `if:` can skip what runs the script (after %j)',
        (at) => {
            const indent = at.startsWith('jobs') ? '        ' : '              '
            const text = workflow(push('branches: [main]'), null, 'env:\n    PUSH_BRANCHES: main').replace(
                at,
                `${at}${indent}if: github.event_name == 'pull_request'\n`,
            )
            expect(said(text).text).toContain('an `if:` can skip')
        },
    )

    it('still reports disagreeing lists under a path filter', () => {
        const result = said(workflow(push("branches: [main]\n        paths: ['src/**']"), 'main trunk'))
        expect(result.text).toContain('PUSH_BRANCHES names trunk')
        expect(result.text).toContain('filters by path')
    })

    it('says it did not check a variable set where it does not read', () => {
        const text = workflow(push('branches: [main]'), null).replace(
            '        steps:',
            '        container:\n            env:\n                PUSH_BRANCHES: main trunk\n        steps:',
        )
        expect(said(text).text).toContain('somewhere doctor does not read')
    })

    it('reads a number as its text', () => {
        expect(said(workflow(push("branches: ['123']"), '123')).status).toBe('ok')
    })

    it('says when a pattern might match a name it reports', () => {
        const result = said(workflow(push("branches: ['ma*']"), 'main'))
        expect(result.text).toContain('unless a pattern there matches it')
    })

    it('prints no control character a workflow holds', () => {
        const result = said(workflow(push('branches: [main]'), '"main \\e[2Ktrunk"'))
        expect(result.text).toContain('?[2Ktrunk')
        expect(result.text).not.toContain('\u001b')
    })

    it('prints no control character a job id holds', () => {
        const text = workflow(push('branches: [main]'), 'main trunk').replace('    secret-scan:', '    "scan\\e[2K":')
        const result = said(text)
        expect(result.text).toContain('(job scan?[2K)')
        expect(result.text).not.toContain('\u001b')
    })

    it.each(['workflow', 'job'])('reads a value set in the %s env', (level) => {
        const env = 'env:\n    PUSH_BRANCHES: main trunk'
        const text =
            level === 'workflow'
                ? workflow(push('branches: [main]'), null, env)
                : workflow(push('branches: [main]'), null).replace(
                      '        steps:',
                      '        env:\n            PUSH_BRANCHES: main trunk\n        steps:',
                  )
        expect(said(text).text).toContain('PUSH_BRANCHES names trunk')
    })

    it('judges every workflow that sets it, and reports the one that disagrees', () => {
        const results = secretScanBranchReport([
            { file: FILE, text: workflow(push('branches: [main]')) },
            { file: '.github/workflows/nightly.yml', text: workflow(push('branches: [main]'), 'main trunk') },
        ])
        expect(results).toHaveLength(1)
        expect(results[0]!.status).toBe('report')
        expect(results[0]!.lines).toHaveLength(1)
        expect(results[0]!.lines[0]).toContain('nightly.yml (job secret-scan)')
    })

    it.each([
        ['no workflow', []],
        ['a workflow that never mentions it', [{ file: FILE, text: workflow(push('branches: [main]'), null) }]],
        ['a comment that mentions it', [{ file: FILE, text: 'on: push\njobs: {}\n# PUSH_BRANCHES\n' }]],
    ])('says nothing for %s', (_, workflows) => {
        expect(secretScanBranchReport(workflows)).toEqual([])
    })

    it('reads SSSB’s own workflow as agreeing', () => {
        const text = readFileSync(path.resolve(__dirname, '../..', FILE), 'utf8')
        expect(said(text).status).toBe('ok')
    })
})

/**
 * The secret scan's floor, `SSSB_TOOLS_FLOOR`, against the root's `@sssb/tools` range (safeinsights/sssb#1184): a
 * floor behind the range lets a pull request lower the range to it, and `sssb pin` is what raises it.
 */
describe('secretScanFloorReport', () => {
    const floored = (line: string, file = FILE) => ({
        file,
        text: [
            'jobs:',
            '    secret-scan:',
            '        steps:',
            '            - name: gitleaks allowlist check (sssb check-gitleaks)',
            '              env:',
            `                  ${line}`,
            '              run: |',
            '                  [ -n "$SSSB_TOOLS_FLOOR" ]',
            '                  node package/bin/sssb.js check-gitleaks ./gitleaks',
            '',
        ].join('\n'),
    })
    const unfloored = {
        file: '.github/workflows/scan.yml',
        text: 'jobs:\n    scan:\n        steps:\n            - run: pnpm exec sssb check-gitleaks ./gitleaks\n',
    }
    const judged = (workflows: { file: string; text: string }[], spec: string | null) => {
        const results = secretScanFloorReport(workflows, spec)
        expect(results).toHaveLength(1)
        const [result] = results
        return { status: result!.status, title: result!.title, text: [result!.title, ...result!.lines].join('\n') }
    }

    it('reports a floor below the range’s lower bound, naming both, the line and `sssb pin`', () => {
        const result = judged([floored('SSSB_TOOLS_FLOOR: 0.2.0')], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.title).toContain('SSSB_TOOLS_FLOOR is behind')
        expect(result.text).toContain(
            `${FILE}:6: SSSB_TOOLS_FLOOR is 0.2.0, below 0.3.1, the lower bound of package.json's @sssb/tools (^0.3.1)`,
        )
        expect(result.text).toContain('`pnpm exec sssb pin` raises it')
    })

    it.each([
        ['at the lower bound', 'SSSB_TOOLS_FLOOR: 0.3.1', '^0.3.1'],
        ['above it', 'SSSB_TOOLS_FLOOR: 0.4.0', '~0.3.1'],
        ['at it, written with leading zeros', 'SSSB_TOOLS_FLOOR: 0.03.1', '0.3.1'],
        ['quoted, with a comment', "SSSB_TOOLS_FLOOR: '0.3.1' # ours", '0.3.1'],
    ])('is ok for a floor %s', (_, line, spec) => {
        const result = judged([floored(line)], spec)
        expect(result.status).toBe('ok')
        expect(result.title).toContain('SSSB_TOOLS_FLOOR is not below')
    })

    it.each([
        ['a flow map', '{ SSSB_TOOLS_FLOOR: 0.2.0 }'],
        ['a space before the colon', 'SSSB_TOOLS_FLOOR : 0.2.0'],
        ['a placeholder', 'SSSB_TOOLS_FLOOR: 0.x.y'],
        ['an expression', 'SSSB_TOOLS_FLOOR: ${{ vars.FLOOR }}'],
    ])('advises how to write %s, which `sssb pin` cannot edit, and does not say pin raises it', (_, line) => {
        const result = judged([floored(line)], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.text).toContain('cannot edit')
        expect(result.text).toContain('write it `SSSB_TOOLS_FLOOR: 0.3.1` on a line of its own')
        expect(result.text).not.toContain('pin` raises it')
    })

    it.each([
        ['workspace:*', 'workspace:*'],
        ['a tarball', 'file:sssb-tools-0.3.1.tgz'],
        ['no @sssb/tools', null],
    ])('says it could not compare for %s, never ok', (_, spec) => {
        const result = judged([floored('SSSB_TOOLS_FLOOR: 0.2.0')], spec)
        expect(result.status).toBe('report')
        expect(result.title).toContain('not checked')
        expect(result.text).toContain('is not a registry version')
    })

    it('reports a workflow that runs `sssb check-gitleaks` with no floor, though another has one', () => {
        const result = judged([floored('SSSB_TOOLS_FLOOR: 0.3.1'), unfloored], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.text).toContain(
            '.github/workflows/scan.yml (job scan) runs sssb check-gitleaks with no SSSB_TOOLS_FLOOR',
        )
        expect(result.text).toContain('replace that step')
        expect(result.text).not.toContain('pin` raises it')
    })

    it('reports both a floor behind and a workflow with none', () => {
        const result = judged([floored('SSSB_TOOLS_FLOOR: 0.2.0'), unfloored], '^0.3.1')
        expect(result.text).toContain('below 0.3.1')
        expect(result.text).toContain('with no SSSB_TOOLS_FLOOR')
    })

    it('reports a floor no script reads: the env alone checks nothing', () => {
        const envOnly = floored('SSSB_TOOLS_FLOOR: 0.3.1')
        envOnly.text = envOnly.text.replace('                  [ -n "$SSSB_TOOLS_FLOOR" ]\n', '')
        const result = judged([envOnly], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.text).toContain(`${FILE} (job secret-scan) runs sssb check-gitleaks and no step of it reads`)
        expect(result.text).toContain('replace that step')
    })

    it('reports a second job that runs the check with no floor, in the same file as one that has it', () => {
        const both = floored('SSSB_TOOLS_FLOOR: 0.3.1')
        both.text += '    other:\n        steps:\n            - run: pnpm exec sssb check-gitleaks ./gitleaks\n'
        const result = judged([both], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.text).toContain(`${FILE} (job other) runs sssb check-gitleaks with no SSSB_TOOLS_FLOOR`)
        expect(result.text).not.toContain('job secret-scan')
    })

    it('takes a floor checked in a step before the one that runs the check, from the job’s env', () => {
        const split = {
            file: FILE,
            text:
                'jobs:\n    scan:\n        env:\n            SSSB_TOOLS_FLOOR: 0.3.1\n        steps:\n' +
                '            - run: ./floor.sh "${SSSB_TOOLS_FLOOR}"\n            - run: sssb check-gitleaks ./gitleaks\n',
        }
        expect(judged([split], '^0.3.1').status).toBe('ok')
    })

    it('does not take a script line that prints the floor for a floor line', () => {
        const printing = floored('SSSB_TOOLS_FLOOR: 0.3.1')
        printing.text = printing.text.replace(
            '[ -n "$SSSB_TOOLS_FLOOR" ]',
            'echo "SSSB_TOOLS_FLOOR: $SSSB_TOOLS_FLOOR"',
        )
        expect(judged([printing], '^0.3.1').status).toBe('ok')
    })

    it('leaves `check-gitleaks --no-scan`, and a step only named for the check, alone', () => {
        const text =
            'jobs:\n    lint:\n        steps:\n            - name: not sssb check-gitleaks\n              run: pnpm lint\n' +
            '            - run: pnpm exec sssb check-gitleaks --no-scan\n'
        expect(secretScanFloorReport([{ file: FILE, text }], '^0.3.1')).toEqual([])
    })

    it('says it cannot tell for a workflow that is not YAML it can read', () => {
        const result = judged([{ file: FILE, text: 'jobs: [\nrun: sssb check-gitleaks' }], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.title).toContain('not checked')
    })

    it('cannot tell where a script assigns the floor it reads', () => {
        const assigned = floored('SSSB_TOOLS_FLOOR: 0.3.1')
        assigned.text = assigned.text.replace('[ -n "$SSSB_TOOLS_FLOOR" ]', 'export SSSB_TOOLS_FLOOR=0.1.0')
        const result = judged([assigned], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.text).toContain('a script sets SSSB_TOOLS_FLOOR')
    })

    it('says a floor above the range is one the scan refuses', () => {
        const result = judged([floored('SSSB_TOOLS_FLOOR: 0.5.0')], '^0.3.1')
        expect(result.text).toContain('0.5.0 (above the range, which the scan refuses until the range reaches it)')
    })

    it('lets no control character of the root’s range reach the terminal', () => {
        const result = judged([floored('SSSB_TOOLS_FLOOR: 0.3.1')], '\u001b[2Kowned')
        expect(result.text).not.toContain('\u001b')
    })

    /** The step with its script's first line, the one that reads the floor, replaced. */
    const scripted = (line: string, floor = 'SSSB_TOOLS_FLOOR: 0.3.1') => {
        const workflow = floored(floor)
        workflow.text = workflow.text.replace('[ -n "$SSSB_TOOLS_FLOOR" ]', () => line)
        return workflow
    }

    it.each([
        ['a default expansion', 'floor="${SSSB_TOOLS_FLOOR:?not set}"'],
        ['an expression', 'floor="${{ env.SSSB_TOOLS_FLOOR }}"'],
        ['node’s environment', 'node -e "process.exit(!process.env.SSSB_TOOLS_FLOOR)"'],
        ['a message that names it after a comma', 'echo "range $spec, SSSB_TOOLS_FLOOR: $SSSB_TOOLS_FLOOR"'],
    ])('takes %s in a script for a read of the floor, and for no floor line', (_, line) => {
        expect(judged([scripted(line)], '^0.3.1').status).toBe('ok')
    })

    it.each([
        ['through $GITHUB_ENV', 'echo "SSSB_TOOLS_FLOOR=0.1.0" >> "$GITHUB_ENV"'],
        ['after `then`', 'if true; then SSSB_TOOLS_FLOOR=0.1.0; fi'],
        ['by expansion', ': "${SSSB_TOOLS_FLOOR:=0.1.0}"'],
    ])('cannot tell where a script assigns the floor %s', (_, line) => {
        const result = judged([scripted(line)], '^0.3.1')
        expect(result.status).toBe('report')
        expect(result.title).toContain('not checked')
    })

    it('claims nothing about a script file named for the check, and reads `--no-scan` a command at a time', () => {
        const runs = (run: string) => ({
            file: FILE,
            text: `jobs:\n    scan:\n        steps:\n            - run: ${JSON.stringify(run)}\n`,
        })
        for (const run of ['bash .github/scripts/check-gitleaks.sh', 'pnpm exec sssb check-gitleaks \\\n  --no-scan'])
            expect(secretScanFloorReport([runs(run)], '^0.3.1'), run).toEqual([])
        const both = judged([runs('sssb check-gitleaks --no-scan && sssb check-gitleaks ./gitleaks')], '^0.3.1')
        expect(both.text).toContain('with no SSSB_TOOLS_FLOOR')
    })

    // safeinsights/sssb#1326: a comment reads nothing, and a script's text declares nothing.
    it.each([
        ['a trailing comment', 'echo hi # $SSSB_TOOLS_FLOOR'],
        ['a comment after a command', 'echo hi;# $SSSB_TOOLS_FLOOR'],
    ])('does not take %s for a read of the floor', (_, line) => {
        const result = judged([scripted(line)], '^0.3.1')
        expect(result.text).toContain('no step of it reads SSSB_TOOLS_FLOOR')
    })

    it('takes a `#` inside quotes, or one that ends a word, for no comment', () => {
        for (const line of ['echo "#1 $SSSB_TOOLS_FLOOR"', 'echo a#b \\# $SSSB_TOOLS_FLOOR'])
            expect(judged([scripted(line)], '^0.3.1').status, line).toBe('ok')
    })

    it('takes a floor line in a script’s heredoc for no floor', () => {
        const heredoc = floored('SSSB_TOOLS_FLOOR: 0.3.1')
        heredoc.text = heredoc.text.replace(
            '[ -n "$SSSB_TOOLS_FLOOR" ]',
            () => '[ -n "$SSSB_TOOLS_FLOOR" ]\n                  SSSB_TOOLS_FLOOR: 0.1.0',
        )
        expect(judged([heredoc], '^0.3.1').status).toBe('ok')
    })

    it('lets no format character of a floor line reach the terminal', () => {
        const result = judged([floored('SSSB_TOOLS_FLOOR: \u202e0.1.0')], '^0.3.1')
        expect(result.text).not.toContain('\u202e')
    })

    it('says nothing where nothing runs the check, a comment included', () => {
        expect(
            secretScanFloorReport([{ file: FILE, text: '# we run sssb check-gitleaks elsewhere\n' }], '^0.3.1'),
        ).toEqual([])
        expect(secretScanFloorReport([], null)).toEqual([])
    })
})
