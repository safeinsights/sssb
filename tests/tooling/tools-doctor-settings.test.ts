import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
    claudeConfigDir,
    failureOf,
    ghGet,
    githubReports,
    isCi,
    originRepository,
    pluginReport,
    requiredCheckReport,
    requiredContexts,
    REQUIRED_CHECK,
    reusableWorkflowCalls,
    reusableWorkflowReport,
    settingsReports,
    vulnerabilityReportingReport,
} from '../../packages/tools/src/commands/doctor-settings.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `sssb doctor`'s reports of the adopter's own settings (packages/tools/src/commands/doctor-settings.js, adoption
 * review follow-up 8): each report line is driven with `gh` stubbed, either as a function standing in for one GitHub
 * GET or, for the process boundary, as a real executable on PATH.
 */

type Answer = { ok: true; json: unknown } | { ok: false; kind: string; http: number | null; message: string }
const yes = (json: unknown): Answer => ({ ok: true, json })
const no = (kind: string, message: string, http: number | null = null): Answer => ({ ok: false, kind, http, message })

/** A `gh` that answers from a table by API path, and records every path it was asked for. */
function stubGh(table: Record<string, Answer>) {
    const asked: string[] = []
    const gh = (apiPath: string) => {
        asked.push(apiPath)
        return (table[apiPath] ?? no('not-found', 'Not Found', 404)) as never
    }
    return { gh, asked }
}

const REPO = 'acme-org/acme'
const RULES = `repos/${REPO}/rules/branches/main?per_page=100`
const PROTECTION = `repos/${REPO}/branches/main/protection/required_status_checks`
const ruleset = (...contexts: string[]) => [
    { type: 'deletion' },
    {
        type: 'required_status_checks',
        parameters: { required_status_checks: contexts.map((context) => ({ context })) },
    },
]
const NOT_PROTECTED = no('not-found', 'Branch not protected', 404)

describe('isCi', () => {
    it.each([
        [{ CI: 'true' }, true],
        [{ CI: '1' }, true],
        [{ CI: 'false' }, false],
        [{ CI: '0' }, false],
        [{ CI: '' }, false],
        [{}, false],
    ])('%j -> %s', (env, expected) => {
        expect(isCi(env)).toBe(expected)
    })
})

describe('failureOf: what a failed `gh api` call means', () => {
    it('signed out', () => {
        expect(failureOf('To get started with GitHub CLI, please run:  gh auth login', '')).toMatchObject({
            kind: 'auth',
        })
        expect(failureOf('gh: Bad credentials (HTTP 401)', '{"message":"Bad credentials"}')).toMatchObject({
            kind: 'auth',
            http: 401,
        })
    })
    it('offline', () => {
        expect(failureOf('error connecting to api.github.com', '')).toMatchObject({ kind: 'network' })
        expect(
            failureOf('Get "https://api.github.com/x": dial tcp: lookup api.github.com: no such host', ''),
        ).toMatchObject({ kind: 'network' })
    })
    it('forbidden, with GitHub’s own words', () => {
        expect(
            failureOf(
                'gh: Resource not accessible (HTTP 403)',
                '{"message":"Resource not accessible by personal access token"}',
            ),
        ).toEqual({
            ok: false,
            kind: 'forbidden',
            http: 403,
            message: 'GitHub refused (HTTP 403: Resource not accessible by personal access token)',
        })
    })
    it('not found, keeping the body (the two 404s differ)', () => {
        expect(failureOf('gh: Branch not protected (HTTP 404)', '{"message":"Branch not protected"}')).toMatchObject({
            kind: 'not-found',
            message: 'Branch not protected',
        })
        expect(failureOf('gh: Not Found (HTTP 404)', '')).toMatchObject({ kind: 'not-found', http: 404 })
    })
    it('anything else keeps gh’s first line', () => {
        expect(failureOf('gh: boom (HTTP 500)\nmore', '')).toMatchObject({
            kind: 'error',
            message: 'gh: boom (HTTP 500)',
        })
    })
})

describe('requiredContexts', () => {
    it('reads a ruleset’s required checks and branch protection’s contexts and checks', () => {
        expect(
            requiredContexts(
                yes(ruleset('a', 'b')) as never,
                yes({ contexts: ['c'], checks: [{ context: 'c' }, { context: 'd' }] }) as never,
            ),
        ).toEqual({ fromRules: ['a', 'b'], fromProtection: ['c', 'd'] })
    })
    it('reads nothing from a failure', () => {
        expect(requiredContexts(no('error', 'x') as never, NOT_PROTECTED as never)).toEqual({
            fromRules: [],
            fromProtection: [],
        })
    })
})

describe('requiredCheckReport: is `sssb / all-checks` required on the default branch', () => {
    it('is ok when a ruleset requires it', () => {
        const { gh } = stubGh({ [RULES]: yes(ruleset(REQUIRED_CHECK)), [PROTECTION]: NOT_PROTECTED })
        expect(requiredCheckReport(REPO, 'main', gh)).toEqual({
            status: 'ok',
            title: 'github: sssb / all-checks is a required check on main (a ruleset requires it)',
        })
    })

    it('is ok when branch protection requires it (by contexts, or by checks)', () => {
        for (const protection of [
            { contexts: [REQUIRED_CHECK] },
            { checks: [{ context: REQUIRED_CHECK, app_id: 15368 }] },
        ]) {
            const { gh } = stubGh({ [RULES]: yes([]), [PROTECTION]: yes(protection) })
            expect(requiredCheckReport(REPO, 'main', gh)).toEqual({
                status: 'ok',
                title: 'github: sssb / all-checks is a required check on main (branch protection requires it)',
            })
        }
    })

    it('reports, never fails, that it is NOT required when nothing is protected', () => {
        const { gh } = stubGh({ [RULES]: yes([]), [PROTECTION]: NOT_PROTECTED })
        const report = requiredCheckReport(REPO, 'main', gh)
        expect(report.status).toBe('report')
        expect(report.title).toMatch(
            /^github: sssb \/ all-checks is a required check on main: it is not \(reported, not failed:/,
        )
        expect(report.lines).toEqual(['nothing is a required check on main'])
    })

    it('reports that it is not required when other checks are, and names them', () => {
        const { gh } = stubGh({
            [RULES]: yes(ruleset('secret-scan')),
            [PROTECTION]: yes({ contexts: ['workspace-checks'], checks: [{ context: 'workspace-checks' }] }),
        })
        const report = requiredCheckReport(REPO, 'main', gh)
        expect(report.title).toMatch(/: it is not \(reported, not failed:/)
        expect(report.lines).toEqual(['required today: secret-scan, workspace-checks'])
    })

    it('does not claim "not required" when branch protection could not be read', () => {
        const { gh } = stubGh({
            [RULES]: yes([]),
            [PROTECTION]: no('forbidden', 'GitHub refused (HTTP 403: Resource not accessible)', 403),
        })
        const report = requiredCheckReport(REPO, 'main', gh)
        expect(report.status).toBe('report')
        expect(report.title).toMatch(/: not confirmed: no ruleset requires it, but not everything could be read$/)
        expect(report.lines).toEqual(['branch protection: GitHub refused (HTTP 403: Resource not accessible)'])
    })

    it('does not claim "not required" when the rulesets could not be read', () => {
        const { gh } = stubGh({ [RULES]: no('error', 'gh failed'), [PROTECTION]: NOT_PROTECTED })
        expect(requiredCheckReport(REPO, 'main', gh).lines).toEqual(['rulesets: gh failed'])
    })

    it('still finds it in branch protection when the rulesets could not be read', () => {
        const { gh } = stubGh({ [RULES]: no('error', 'gh failed'), [PROTECTION]: yes({ contexts: [REQUIRED_CHECK] }) })
        expect(requiredCheckReport(REPO, 'main', gh).status).toBe('ok')
    })

    it('asks about the branch it is given, encoded', () => {
        const { gh, asked } = stubGh({})
        requiredCheckReport(REPO, 'release/1', gh)
        expect(asked).toEqual([
            `repos/${REPO}/rules/branches/release%2F1?per_page=100`,
            `repos/${REPO}/branches/release%2F1/protection/required_status_checks`,
            `repos/${REPO}/branches/release%2F1`,
        ])
    })

    it('says "it is not" for a branch that is protected without required status checks', () => {
        const { gh } = stubGh({
            [RULES]: yes([]),
            [PROTECTION]: no('not-found', 'Required status checks not enabled', 404),
        })
        const report = requiredCheckReport(REPO, 'main', gh)
        expect(report.title).toMatch(/: it is not \(reported, not failed:/)
        expect(report.lines).toEqual(['nothing is a required check on main'])
    })

    it('falls back to the branch itself, which any reader may read, when branch protection is admin-only', () => {
        const forbidden = no('forbidden', 'GitHub refused (HTTP 403)', 403)
        const branch = `repos/${REPO}/branches/main`
        const requires = stubGh({
            [RULES]: yes([]),
            [PROTECTION]: forbidden,
            [branch]: yes({ protected: true, protection: { required_status_checks: { contexts: [REQUIRED_CHECK] } } }),
        })
        expect(requiredCheckReport(REPO, 'main', requires.gh)).toMatchObject({
            status: 'ok',
            title: expect.stringContaining('(branch protection requires it)'),
        })
        const other = stubGh({
            [RULES]: yes([]),
            [PROTECTION]: forbidden,
            [branch]: yes({ protected: true, protection: { required_status_checks: { contexts: ['other'] } } }),
        })
        expect(requiredCheckReport(REPO, 'main', other.gh)).toMatchObject({
            status: 'report',
            lines: ['required today: other'],
        })
        const unprotected = stubGh({ [RULES]: yes([]), [PROTECTION]: forbidden, [branch]: yes({ protected: false }) })
        expect(requiredCheckReport(REPO, 'main', unprotected.gh).title).toMatch(/: it is not \(reported/)
    })

    it("reads what a non-admin account is really answered on SSSB's own repository (captured, 2026-11-19)", () => {
        // Branch protection's own endpoint: 404 "Not Found". The branch: protected (by a ruleset), classic protection off.
        const answers = (rules: unknown) => ({
            [RULES]: yes(rules),
            [PROTECTION]: no('not-found', 'Not Found', 404),
            [`repos/${REPO}/branches/main`]: yes({
                protected: true,
                protection: {
                    enabled: false,
                    required_status_checks: { enforcement_level: 'off', contexts: [], checks: [] },
                },
            }),
        })
        const ruleRequires = stubGh(answers([...ruleset(REQUIRED_CHECK, 'repo-checks')]))
        expect(requiredCheckReport(REPO, 'main', ruleRequires.gh).status).toBe('ok')
        const nothing = stubGh(answers([{ type: 'deletion' }]))
        expect(requiredCheckReport(REPO, 'main', nothing.gh)).toMatchObject({
            status: 'report',
            lines: ['nothing is a required check on main'],
        })
    })

    it('does not call a protected branch "not required" when its answer carries no required checks, or the rules are no list', () => {
        const forbidden = no('forbidden', 'GitHub refused (HTTP 403)', 403)
        const branch = `repos/${REPO}/branches/main`
        const bare = stubGh({ [RULES]: yes([]), [PROTECTION]: forbidden, [branch]: yes({ protected: true }) })
        expect(requiredCheckReport(REPO, 'main', bare.gh).title).toMatch(/: not confirmed:/)
        const off = stubGh({
            [RULES]: yes([]),
            [PROTECTION]: forbidden,
            [branch]: yes({
                protected: true,
                protection: { required_status_checks: { enforcement_level: 'off', contexts: [REQUIRED_CHECK] } },
            }),
        })
        expect(requiredCheckReport(REPO, 'main', off.gh).title).toMatch(/: it is not \(reported/)
        const odd = stubGh({ [RULES]: yes({ message: 'proxy' }), [PROTECTION]: NOT_PROTECTED })
        const report = requiredCheckReport(REPO, 'main', odd.gh)
        expect(report.title).toMatch(/: not confirmed:/)
        expect(report.lines).toEqual(['rulesets: GitHub answered with something that is not a list'])
    })

    it('survives a body shaped unlike GitHub documents', () => {
        const { gh } = stubGh({
            [RULES]: yes([{ type: 'required_status_checks', parameters: { required_status_checks: 'nope' } }]),
            [PROTECTION]: yes({ contexts: 'nope', checks: { not: 'a list' } }),
        })
        expect(requiredCheckReport(REPO, 'main', gh).lines).toEqual(['nothing is a required check on main'])
    })
})

describe('vulnerabilityReportingReport', () => {
    const PVR = `repos/${REPO}/private-vulnerability-reporting`
    it('is ok when it is on', () => {
        const { gh } = stubGh({ [PVR]: yes({ enabled: true }) })
        expect(vulnerabilityReportingReport(REPO, gh)).toEqual({
            status: 'ok',
            title: 'github: private vulnerability reporting is on',
        })
    })
    it('reports, never fails, that it is off', () => {
        const { gh } = stubGh({ [PVR]: yes({ enabled: false }) })
        const report = vulnerabilityReportingReport(REPO, gh)
        expect(report.status).toBe('report')
        expect(report.title).toMatch(/^github: private vulnerability reporting is off \(reported, not failed:/)
    })
    it('says "not checked", with the reason, when it cannot be read', () => {
        const { gh } = stubGh({ [PVR]: no('forbidden', 'GitHub refused (HTTP 403)', 403) })
        expect(vulnerabilityReportingReport(REPO, gh)).toEqual({
            status: 'report',
            title: 'github: private vulnerability reporting: not checked: GitHub refused (HTTP 403)',
        })
    })
})

describe('reusableWorkflowReport: can a private organization repository call SSSB’s reusable workflow', () => {
    const CALL = 'safeinsights/sssb/.github/workflows/app-checks.yml@' + 'a'.repeat(40)
    const ORG = 'orgs/acme-org/actions/permissions'
    const REPOSITORY = `repos/${REPO}/actions/permissions`
    const allAllowed = { enabled: true, allowed_actions: 'all' }

    it('is ok when both levels allow everything', () => {
        const { gh } = stubGh({ [ORG]: yes(allAllowed), [REPOSITORY]: yes(allAllowed) })
        const report = reusableWorkflowReport(REPO, [CALL], gh)
        expect(report.status).toBe('ok')
        expect(report.title).toBe("github: this private repository can call SSSB's reusable workflow: yes")
    })

    it('reports that it cannot when the organization allows only its own', () => {
        const { gh } = stubGh({
            [ORG]: yes({ enabled: true, allowed_actions: 'local_only' }),
            [REPOSITORY]: yes(allAllowed),
        })
        const report = reusableWorkflowReport(REPO, [CALL], gh)
        expect(report.status).toBe('report')
        expect(report.title).toMatch(
            /: it cannot \(reported, not failed: allow public reusable workflows in the organization/,
        )
        expect(report.lines?.[0]).toBe(
            `the organization's Actions policy: only the organization's own actions and reusable workflows, and ${CALL} is not`,
        )
    })

    it("lets the organization's own workflows through whatever the policy says, and holds a foreign one to it", () => {
        const own = 'acme-org/shared/.github/workflows/checks.yml@main'
        for (const allowed_actions of ['local_only', 'selected']) {
            const { gh } = stubGh({
                [ORG]: yes({ enabled_repositories: 'all', allowed_actions }),
                [REPOSITORY]: yes({ enabled: true, allowed_actions }),
            })
            const report = reusableWorkflowReport(REPO, [own], gh)
            expect(report.status).toBe('ok')
            expect(report.lines?.[0]).toBe(
                `the organization's Actions policy: ${allowed_actions}, and ${own} is the organization's own`,
            )
        }
        const { gh } = stubGh({
            [ORG]: yes({ enabled_repositories: 'all', allowed_actions: 'local_only' }),
            [REPOSITORY]: yes(allAllowed),
        })
        const mixed = reusableWorkflowReport(REPO, [own, CALL], gh)
        expect(mixed.status).toBe('report')
        expect(mixed.lines?.[0]).toBe(
            `the organization's Actions policy: only the organization's own actions and reusable workflows, and ${CALL} is not`,
        )
    })

    it('does not say "yes" for what it did not read: selected repositories, or a blocking pattern', () => {
        const selectedRepos = stubGh({
            [ORG]: yes({ enabled_repositories: 'selected', allowed_actions: 'all' }),
            [REPOSITORY]: no('forbidden', 'GitHub refused (HTTP 403)', 403),
        })
        const first = reusableWorkflowReport(REPO, [CALL], selectedRepos.gh)
        expect(first.status).toBe('report')
        expect(first.title).toMatch(/: not checked: neither policy could be read$/)
        const blocking = stubGh({
            [ORG]: yes({ enabled_repositories: 'all', allowed_actions: 'selected' }),
            [`${ORG}/selected-actions`]: yes({ patterns_allowed: ['*', '!safeinsights/*'] }),
            [REPOSITORY]: no('forbidden', 'GitHub refused (HTTP 403)', 403),
        })
        const second = reusableWorkflowReport(REPO, [CALL], blocking.gh)
        expect(second.status).toBe('report')
        expect(second.lines?.[0]).toBe(
            "the organization's Actions policy: selected actions only, with a blocking pattern (!…) that was not evaluated",
        )
    })

    it('reports that it cannot when Actions are enabled for no repository of the organization', () => {
        const { gh } = stubGh({
            [ORG]: yes({ enabled_repositories: 'none', allowed_actions: 'all' }),
            [REPOSITORY]: no('forbidden', 'GitHub refused (HTTP 403)', 403),
        })
        const report = reusableWorkflowReport(REPO, [CALL], gh)
        expect(report.status).toBe('report')
        expect(report.title).toMatch(/: it cannot/)
        expect(report.lines?.[0]).toBe("the organization's Actions policy: Actions are enabled for no repository")
    })

    it('reports that it cannot when Actions are not enabled for the repository', () => {
        const { gh } = stubGh({ [ORG]: yes(allAllowed), [REPOSITORY]: yes({ enabled: false }) })
        const report = reusableWorkflowReport(REPO, [CALL], gh)
        expect(report.title).toMatch(/: it cannot/)
        expect(report.lines?.[1]).toBe("the repository's Actions policy: Actions are not enabled")
    })

    it('judges a selected-actions policy by its patterns', () => {
        const selected = yes({ enabled: true, allowed_actions: 'selected' })
        const allowing = stubGh({
            [ORG]: selected,
            [`${ORG}/selected-actions`]: yes({
                patterns_allowed: ['actions/*', 'safeinsights/sssb/.github/workflows/*@*'],
            }),
            [REPOSITORY]: yes(allAllowed),
        })
        expect(reusableWorkflowReport(REPO, [CALL], allowing.gh).status).toBe('ok')
        const blocking = stubGh({
            [ORG]: selected,
            [`${ORG}/selected-actions`]: yes({ patterns_allowed: ['actions/*', 'someone/else@*'] }),
            [REPOSITORY]: yes(allAllowed),
        })
        const report = reusableWorkflowReport(REPO, [CALL], blocking.gh)
        expect(report.status).toBe('report')
        expect(report.lines?.[0]).toBe(
            `the organization's Actions policy: selected actions only, and none of its 2 pattern(s) matches ${CALL}`,
        )
    })

    it('does not guess when neither level can be read', () => {
        const { gh } = stubGh({
            [ORG]: no('forbidden', 'GitHub refused (HTTP 403)', 403),
            [REPOSITORY]: yes({ enabled: true, allowed_actions: 'selected' }),
            [`repos/${REPO}/actions/permissions/selected-actions`]: no('forbidden', 'GitHub refused (HTTP 403)', 403),
        })
        const report = reusableWorkflowReport(REPO, [CALL], gh)
        expect(report.status).toBe('report')
        expect(report.title).toMatch(/: not checked: neither policy could be read$/)
    })

    it('is ok “as far as read” when only one level could be read', () => {
        const { gh } = stubGh({
            [ORG]: no('forbidden', 'GitHub refused (HTTP 403)', 403),
            [REPOSITORY]: yes(allAllowed),
        })
        const report = reusableWorkflowReport(REPO, [CALL], gh)
        expect(report.status).toBe('ok')
        expect(report.title).toMatch(/: yes, as far as the policies that could be read go$/)
        expect(report.lines?.[0]).toBe("the organization's Actions policy: not read: GitHub refused (HTTP 403)")
    })

    it('says "not checked" when no workflow calls one', () => {
        const { gh, asked } = stubGh({})
        expect(reusableWorkflowReport(REPO, [], gh)).toEqual({
            status: 'report',
            title: "github: this private repository can call SSSB's reusable workflow: not checked: no workflow under .github/workflows calls one",
        })
        expect(asked).toEqual([])
    })
})

describe('reusableWorkflowCalls', () => {
    it('lists the whole `uses` of each call of the repository’s workflows, once', () => {
        const text = [
            'jobs:',
            '    sssb:',
            '        uses: Safeinsights/SSSB/.github/workflows/app-checks.yml@' + 'b'.repeat(40) + ' # note',
            '    again:',
            '        uses: safeinsights/sssb/.github/workflows/app-checks.yml@' + 'b'.repeat(40),
            '    other:',
            '        steps:',
            '            - uses: actions/checkout@v4',
            '            - uses: elsewhere/sssb/.github/workflows/x.yml@main',
        ].join('\n')
        expect(reusableWorkflowCalls('safeinsights/sssb', [{ file: 'a.yml', text }])).toEqual([
            'Safeinsights/SSSB/.github/workflows/app-checks.yml@' + 'b'.repeat(40),
            'safeinsights/sssb/.github/workflows/app-checks.yml@' + 'b'.repeat(40),
        ])
    })
})

describe('githubReports', () => {
    const workflows = [
        { file: 'w.yml', text: 'uses: safeinsights/sssb/.github/workflows/app-checks.yml@' + 'c'.repeat(40) },
    ]
    const input = (gh: never) => ({ gh, workflows, kitRepository: 'safeinsights/sssb' })
    const tables = (repo: unknown) => ({
        [`repos/${REPO}`]: yes(repo),
        [`repos/${REPO}/rules/branches/trunk?per_page=100`]: yes(ruleset(REQUIRED_CHECK)),
        [`repos/${REPO}/branches/trunk/protection/required_status_checks`]: NOT_PROTECTED,
        [`repos/${REPO}/private-vulnerability-reporting`]: yes({ enabled: true }),
        [`orgs/acme-org/actions/permissions`]: yes({ enabled: true, allowed_actions: 'all' }),
        [`repos/${REPO}/actions/permissions`]: yes({ enabled: true, allowed_actions: 'all' }),
    })

    it('says "not checked", with the reason, once, when the repository itself cannot be read', () => {
        for (const [failure, reason] of [
            [no('missing', 'gh is not installed'), 'gh is not installed'],
            [no('auth', 'gh is not signed in (run `gh auth login`)'), 'gh is not signed in (run `gh auth login`)'],
            [no('network', 'GitHub could not be reached'), 'GitHub could not be reached'],
            [no('timeout', 'gh did not answer within 8 seconds'), 'gh did not answer within 8 seconds'],
            [no('not-found', 'Not Found', 404), 'Not Found'],
        ] as const) {
            const { gh, asked } = stubGh({ [`repos/${REPO}`]: failure })
            expect(githubReports(REPO, input(gh as never))).toEqual([
                { status: 'report', title: `github settings of ${REPO}: not checked: ${reason}` },
            ])
            expect(asked).toEqual([`repos/${REPO}`])
        }
    })

    it('reads the default branch, and checks the Actions policy only for a private repository in an organization', () => {
        const cases = [
            [{ default_branch: 'trunk', private: true, owner: { type: 'Organization' } }, 3],
            [{ default_branch: 'trunk', private: false, owner: { type: 'Organization' } }, 2],
            [{ default_branch: 'trunk', private: true, owner: { type: 'User' } }, 2],
        ] as const
        for (const [repo, count] of cases) {
            const { gh } = stubGh(tables(repo) as never)
            const reports = githubReports(REPO, input(gh as never))
            expect(reports).toHaveLength(count)
            expect(reports[0]).toMatchObject({
                status: 'ok',
                title: expect.stringContaining('required check on trunk'),
            })
            expect(reports[1]).toMatchObject({ status: 'ok', title: 'github: private vulnerability reporting is on' })
        }
    })

    it('asks only for the settings it reports on', () => {
        const { gh, asked } = stubGh(
            tables({ default_branch: 'trunk', private: false, owner: { type: 'User' } }) as never,
        )
        githubReports(REPO, input(gh as never))
        expect([...asked].sort()).toEqual(
            [
                `repos/${REPO}`,
                `repos/${REPO}/rules/branches/trunk?per_page=100`,
                `repos/${REPO}/branches/trunk/protection/required_status_checks`,
                `repos/${REPO}/private-vulnerability-reporting`,
            ].sort(),
        )
    })
})

describe('pluginReport: is the plugin the workspace enables installed', () => {
    const root = makeTestTmpDir('sssb-plugin-report-')
    const settings = (enabledPlugins: unknown) => ({
        file: '.claude/settings.json',
        text: JSON.stringify({ enabledPlugins }),
    })
    const installed = (plugins: unknown) => ({
        file: '/home/x/.claude/plugins/installed_plugins.json',
        text: JSON.stringify({ version: 2, plugins }),
    })
    const entry = (over: Record<string, unknown>) => [{ scope: 'user', version: '0.2.0', ...over }]

    it('has nothing to say when the workspace enables nothing, or has no settings', () => {
        expect(pluginReport({ settings: null, installed: null, root })).toBeNull()
        expect(pluginReport({ settings: settings({ 'sssb@sssb': false }), installed: null, root })).toBeNull()
        expect(pluginReport({ settings: settings({}), installed: null, root })).toBeNull()
    })

    it('is ok for a user-scope install, or one for this very workspace', () => {
        const user = pluginReport({
            settings: settings({ 'sssb@sssb': true }),
            installed: installed({ 'sssb@sssb': entry({}) }),
            root,
        })
        expect(user).toEqual({
            status: 'ok',
            title: 'claude plugin: sssb@sssb is installed',
            lines: ['sssb@sssb: installed (0.2.0), scope user'],
        })
        const project = pluginReport({
            settings: settings({ 'sssb@sssb': true }),
            installed: installed({ 'sssb@sssb': entry({ scope: 'project', projectPath: root }) }),
            root,
        })
        expect(project?.status).toBe('ok')
    })

    it('reads an older record that keeps one entry, not a list, as a user-level install', () => {
        const report = pluginReport({
            settings: settings({ 'sssb@sssb': true }),
            installed: installed({ 'sssb@sssb': { version: '0.1.0' } }),
            root,
        })
        expect(report).toMatchObject({ status: 'ok', lines: ['sssb@sssb: installed (0.1.0), scope user'] })
    })

    it('reports, never fails, a plugin installed only for another folder', () => {
        const report = pluginReport({
            settings: settings({ 'sssb@sssb': true }),
            installed: installed({ 'sssb@sssb': entry({ scope: 'project', projectPath: '/elsewhere/clone' }) }),
            root,
        })
        expect(report?.status).toBe('report')
        expect(report?.title).toMatch(
            /^claude plugin: sssb@sssb is enabled by \.claude\/settings\.json but not installed \(reported, not failed:/,
        )
        expect(report?.lines).toEqual([
            'sssb@sssb: not installed for this workspace (installed only for /elsewhere/clone): claude plugin install sssb@sssb --scope project',
        ])
    })

    it('reports a plugin the machine has no record of, with the command', () => {
        const absent = pluginReport({
            settings: settings({ 'sssb@sssb': true }),
            installed: installed({ 'other@x': entry({}) }),
            root,
        })
        expect(absent?.status).toBe('report')
        expect(absent?.lines).toEqual([
            'sssb@sssb: not installed for this workspace: claude plugin install sssb@sssb --scope project',
        ])
        const noRecord = pluginReport({ settings: settings({ 'sssb@sssb': true }), installed: null, root })
        expect(noRecord?.status).toBe('report')
        expect(noRecord?.title).toMatch(
            /but not installed: this machine has no plugin install record \(reported, not failed:/,
        )
        expect(noRecord?.lines).toEqual(['claude plugin install sssb@sssb --scope project'])
    })

    it('names only the plugins that are missing, and counts every enabled one (an array of constraints is on)', () => {
        const report = pluginReport({
            settings: settings({ 'sssb@sssb': true, 'two@m': ['>=1'], 'off@m': false }),
            installed: installed({ 'sssb@sssb': entry({}) }),
            root,
        })
        expect(report?.title).toMatch(/^claude plugin: two@m is enabled by/)
        expect(report?.lines).toEqual([
            'sssb@sssb: installed (0.2.0), scope user',
            'two@m: not installed for this workspace: claude plugin install two@m --scope project',
        ])
    })

    it('says "not checked" for settings or a record it cannot read', () => {
        expect(pluginReport({ settings: { file: '.claude/settings.json', text: '{' }, installed: null, root })).toEqual(
            {
                status: 'report',
                title: 'claude plugin: not checked: .claude/settings.json is not JSON doctor can read',
            },
        )
        expect(
            pluginReport({
                settings: settings({ 'sssb@sssb': true }),
                installed: { file: 'installed_plugins.json', text: '{' },
                root,
            }),
        ).toEqual({
            status: 'report',
            title: 'claude plugin: not checked: installed_plugins.json is not JSON doctor can read',
        })
    })
})

/**
 * The installed plugin against the commit the workspace pins its marketplace at (safeinsights/sssb#1200). The record's
 * shape is Claude Code 2.1.354's: `gitCommitSha` is the full commit, and `version` its first 12 characters where the
 * plugin's manifest names no version of its own.
 */
describe('pluginReport: the installed commit against the marketplace’s pin', () => {
    const root = makeTestTmpDir('sssb-plugin-pin-')
    const PIN = 'c2954983a5f9' + '1'.repeat(28)
    const OLD = 'd0d3296ef8a4' + '2'.repeat(28)
    const SOURCE = { source: 'github', repo: 'safeinsights/sssb' }

    const settings = (source: Record<string, unknown> = { ...SOURCE, ref: PIN }) => ({
        file: '.claude/settings.json',
        text: JSON.stringify({
            extraKnownMarketplaces: { sssb: { source } },
            enabledPlugins: { 'sssb@sssb': true },
        }),
    })
    const at = (sha: string, over: Record<string, unknown> = {}) => ({
        scope: 'project',
        projectPath: root,
        version: sha.slice(0, 12),
        gitCommitSha: sha,
        ...over,
    })
    const judge = (
        entries: Record<string, unknown>[],
        given = settings(),
        repository: string | null = 'safeinsights/sssb',
        registered: Record<string, unknown> | null = null,
    ) =>
        pluginReport({
            settings: given,
            installed: {
                file: '/home/x/installed_plugins.json',
                text: JSON.stringify({ version: 2, plugins: { 'sssb@sssb': entries } }),
            },
            root,
            repository,
            known:
                registered === null
                    ? null
                    : { file: '/home/x/known_marketplaces.json', text: JSON.stringify(registered) },
        })!
    const text = (report: { title: string; lines?: string[] }) => [report.title, ...(report.lines ?? [])].join('\n')

    it('is ok for the pinned commit, by the full SHA or by the version’s prefix of it', () => {
        for (const entry of [at(PIN), at(PIN, { gitCommitSha: undefined })]) {
            const report = judge([entry])
            expect(report.status).toBe('ok')
            expect(report.lines).toEqual([`sssb@sssb: installed (c2954983a5f9), scope project, at the pinned commit`])
        }
    })

    it('reports another commit, naming both and the commands that move it', () => {
        const report = judge([at(OLD)])
        expect(report.status).toBe('report')
        expect(report.title).toMatch(/^claude plugin: sssb@sssb is not at the commit .*\(reported, not failed:/)
        expect(report.lines).toEqual([
            `sssb@sssb: installed (d0d3296ef8a4), scope project, at ${OLD}, not ${PIN}, which .claude/settings.json pins`,
            `claude plugin marketplace add 'safeinsights/sssb#${PIN}' --scope project`,
            'claude plugin marketplace update sssb',
            'claude plugin update sssb@sssb --scope project',
            'then restart Claude Code',
            'Where `claude plugin marketplace add` is refused, your user or managed settings declare that marketplace ' +
                'differently: change that entry, then run it again',
        ])
    })

    // safeinsights/sssb#1292: an install takes the commit this machine already holds the marketplace at.
    it('adds the marketplace at the pin ahead of a first install, and once', () => {
        const add = `claude plugin marketplace add 'safeinsights/sssb#${PIN}' --scope project`
        const install = 'claude plugin install sssb@sssb --scope project'
        const refused = expect.stringContaining('Where `claude plugin marketplace add` is refused')
        const report = judge([])
        expect(report.lines).toEqual([
            'sssb@sssb: not installed for this workspace: run these, in order',
            add,
            install,
            refused,
        ])
        // Two plugins of the one marketplace: it is added once, ahead of both installs.
        const one = settings()
        const both = { ...one, text: one.text.replace('"sssb@sssb":true', '"sssb@sssb":true,"two@sssb":true') }
        const unrecorded = pluginReport({ settings: both, installed: null, root, repository: 'safeinsights/sssb' })
        expect(unrecorded?.lines).toEqual([add, install, 'claude plugin install two@sssb --scope project', refused])
        // Where this machine reads the marketplace from a local directory, nothing is re-pointed.
        const local = judge([], settings(), 'safeinsights/sssb', { sssb: { source: { source: 'directory' } } })
        expect(local.lines).toEqual([`sssb@sssb: not installed for this workspace: ${install}`])
        // Nor where there is nothing to pin it to: no ref, a branch, another repository's marketplace.
        for (const given of [
            settings({ ...SOURCE, ref: undefined }),
            settings({ ...SOURCE, ref: 'main' }),
            settings({ ...SOURCE, repo: 'someone/fork' }),
        ])
            expect(judge([], given).lines).toEqual([`sssb@sssb: not installed for this workspace: ${install}`])
    })

    it('compares the SHA, not a manifest’s own version number', () => {
        expect(judge([at(PIN, { version: '0.10.1' })]).status).toBe('ok')
        expect(judge([at(OLD, { version: '0.10.1' })]).status).toBe('report')
        expect(text(judge([at(OLD, { version: '0.10.1' })]))).toContain(`at ${OLD}, not ${PIN}`)
    })

    it.each([
        ['a version number and no SHA', { version: '0.2.0' }],
        ['`unknown`, a directory that is no git checkout', { version: 'unknown' }],
        ['neither a version nor a SHA', { version: undefined }],
        ['a SHA cut short and no version', { version: undefined, gitCommitSha: 'd0d3' }],
        ['a version of digits alone, a date’s say', { version: '202612271200' }],
    ])('says it cannot tell for %s: not another commit, and not ok', (_, over) => {
        const report = judge([at(PIN, { gitCommitSha: undefined, ...over })])
        expect(report.status).toBe('report')
        expect(report.title).toContain('not checked: the install record does not say which commit')
        expect(text(report)).not.toContain('which .claude/settings.json pins')
        expect(text(report)).toContain('cannot be compared')
        expect(text(report)).not.toContain('claude plugin update')
    })

    it.each([
        ['a branch', 'main', 'pins `main`, which is not a full commit SHA'],
        ['a tag', 'v0.41.0', 'pins `v0.41.0`, which is not a full commit SHA'],
        ['an abbreviated SHA', 'c2954983', 'pins `c2954983`, which is not a full commit SHA'],
    ])('does not call it another commit where the pin is %s', (_, ref, said) => {
        const report = judge([at(OLD)], settings({ ...SOURCE, ref }))
        expect(report.status).toBe('ok')
        expect(text(report)).toContain(said)
        expect(text(report)).not.toContain('at the pinned commit')
    })

    it('does not compare with a marketplace that pins no ref, a local directory’s, or another repository’s', () => {
        const none = judge([at(OLD)], settings(SOURCE))
        expect(none.status).toBe('ok')
        expect(text(none)).toContain('pins no commit')
        for (const report of [
            judge([at(OLD)], settings({ source: 'directory', path: '.' })),
            judge([at(OLD)], settings({ source: 'github', repo: 'someone/else', ref: PIN })),
            judge([at(OLD)], settings(), null),
        ]) {
            expect(report.status).toBe('ok')
            expect(report.lines).toEqual(['sssb@sssb: installed (d0d3296ef8a4), scope project'])
        }
    })

    it('does not compare where the marketplace registered on the machine is a local directory’s', () => {
        const registered = (source: string) => ({ sssb: { source: { source, path: '/src/sssb' } } })
        for (const source of ['directory', 'file']) {
            const report = judge([at(OLD)], settings(), 'safeinsights/sssb', registered(source))
            expect(report.status).toBe('ok')
            expect(text(report)).toContain('a local directory')
            expect(text(report)).not.toContain('claude plugin update')
        }
        const github = judge([at(OLD)], settings(), 'safeinsights/sssb', { sssb: { source: SOURCE } })
        expect(github.status).toBe('report')
    })

    it('takes a `git` source for SSSB’s only at github.com itself, so no other host’s url reaches a command', () => {
        // Another host's url, or `github.com` further along one, is nobody's repository (safeinsights/sssb#1287).
        for (const url of [
            'https://evil.example/github.com/safeinsights/sssb',
            'https://notgithub.com/safeinsights/sssb.git',
            'https://github.com:x@evil.example/github.com/safeinsights/sssb',
            'https://github.com/evil/github.com/safeinsights/sssb',
            'https://github.com/evil/x?github.com/safeinsights/sssb',
        ]) {
            const report = judge([at(OLD)], settings({ source: 'git', url, ref: PIN }))
            expect(text(report), url).not.toContain('claude plugin marketplace')
            expect(text(report), url).not.toContain(url)
            expect(report.status, url).toBe('ok')
        }
        // SSSB's repository, by a url that carries a token: compared by nobody, and printed nowhere.
        const withToken = 'https://token@github.com/safeinsights/sssb.git'
        const held = judge([at(OLD)], settings({ source: 'git', url: withToken, ref: PIN }))
        expect(text(held)).not.toContain('claude plugin marketplace')
        expect(text(held)).not.toContain(withToken)
        expect(text(held)).toContain('(not compared:')
        for (const url of ['git@github.com:safeinsights/sssb.git', 'ssh://git@github.com/safeinsights/sssb'])
            expect(judge([at(OLD)], settings({ source: 'git', url, ref: PIN })).status, url).toBe('report')
    })

    it('cannot tell where the record’s SHA and its commit-shaped version disagree', () => {
        const report = judge([at(PIN, { version: OLD.slice(0, 12) })])
        expect(report.status).toBe('report')
        expect(report.title).toContain('not checked')
        expect(text(report)).toContain('does not say which commit')
    })

    it('lets no control or format character of the settings or the record reach the terminal', () => {
        const report = judge([at(OLD, { scope: 'user\u001b[2K', version: 'v\u202e1' })])
        expect(text(report)).not.toContain('\u001b')
        expect(text(report)).not.toContain('\u202e')
    })

    it('quotes a plugin or marketplace name the shell would read as more than a name', () => {
        const given = {
            file: '.claude/settings.json',
            text: JSON.stringify({
                extraKnownMarketplaces: { 'x; touch p': { source: { ...SOURCE, ref: PIN } } },
                enabledPlugins: { 'sssb@x; touch p': true },
            }),
        }
        const report = pluginReport({
            settings: given,
            installed: {
                file: 'installed_plugins.json',
                text: JSON.stringify({ version: 2, plugins: { 'sssb@x; touch p': [at(OLD)] } }),
            },
            root,
            repository: 'safeinsights/sssb',
        })!
        expect(report.lines).toContain("claude plugin marketplace update 'x; touch p'")
        expect(report.lines).toContain("claude plugin update 'sssb@x; touch p' --scope project")
    })

    it('reads a `git` source’s url, and adds that source back, so the settings stay as they are', () => {
        const url = 'https://github.com/safeinsights/sssb.git'
        const report = judge([at(OLD)], settings({ source: 'git', url, ref: PIN }))
        expect(report.lines).toContain(`claude plugin marketplace add '${url}#${PIN}' --scope project`)
    })

    it('says a user-scope install is every workspace’s, where the workspace asks for --scope project', () => {
        const user = judge([at(PIN, { scope: 'user', projectPath: undefined })])
        expect(user.status).toBe('ok')
        expect(user.lines).toEqual([
            'sssb@sssb: installed (c2954983a5f9), scope user, at the pinned commit (this workspace asks for --scope ' +
                'project: a user-scope install is one copy for every workspace on this machine)',
        ])
        const stale = judge([at(OLD, { scope: 'user', projectPath: undefined })])
        expect(stale.lines).toContain('claude plugin update sssb@sssb --scope user')
    })

    it('judges the first install that applies here, which is the one Claude Code loads', () => {
        const user = at(OLD, { scope: 'user', projectPath: undefined })
        const stale = judge([user, at(PIN)])
        expect(stale.status).toBe('report')
        expect(stale.lines).toContain('claude plugin update sssb@sssb --scope user')
        expect(judge([at(PIN), user]).status).toBe('ok')
        // Another folder's install is not this one's, wherever it sits in the list.
        expect(judge([at(OLD, { projectPath: '/elsewhere' }), at(PIN)]).status).toBe('ok')
    })

    it('keeps the missing-install report, with the other plugin’s mismatch in its lines', () => {
        const given = {
            file: '.claude/settings.json',
            text: JSON.stringify({
                extraKnownMarketplaces: { sssb: { source: { ...SOURCE, ref: PIN } } },
                enabledPlugins: { 'sssb@sssb': true, 'two@m': true },
            }),
        }
        const report = judge([at(OLD)], given)
        expect(report.status).toBe('report')
        expect(report.title).toContain('two@m is enabled by .claude/settings.json but not installed')
        expect(text(report)).toContain(`which .claude/settings.json pins`)
    })
})

describe('claudeConfigDir', () => {
    it('is CLAUDE_CONFIG_DIR, else ~/.claude', () => {
        expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: '/c' })).toBe('/c')
        expect(claudeConfigDir({ HOME: '/h' })).toBe('/h/.claude')
    })
})

/** A `gh` executable: answers each path from `<dir>/answers/<path with / as _>.json`, failing with `.fail`'s text; logs argv. */
function fakeGh(dir: string, answers: Record<string, { body?: unknown; fail?: string }>) {
    const bin = path.join(dir, 'bin')
    mkdirSync(bin, { recursive: true })
    const data = path.join(dir, 'answers')
    mkdirSync(data, { recursive: true })
    for (const [apiPath, { body, fail }] of Object.entries(answers)) {
        const key = apiPath.replace(/\//g, '_')
        if (body !== undefined) writeFileSync(path.join(data, `${key}.json`), JSON.stringify(body))
        if (fail !== undefined) writeFileSync(path.join(data, `${key}.fail`), fail)
    }
    const log = path.join(dir, 'gh.log')
    writeFileSync(log, '')
    const script = path.join(bin, 'gh')
    writeFileSync(
        script,
        `#!/bin/sh
echo "$@" >> '${log}'
for last; do :; done
key=$(printf %s "$last" | tr / _)
[ -f '${data}'/"$key".json ] && cat '${data}'/"$key".json
if [ -f '${data}'/"$key".fail ]; then cat '${data}'/"$key".fail >&2; exit 1; fi
if [ -f '${data}'/"$key".json ]; then exit 0; fi
echo 'gh: Not Found (HTTP 404)' >&2
exit 1
`,
    )
    chmodSync(script, 0o755)
    return { bin, log }
}

const PATH = process.env.PATH ?? ''

describe('ghGet: the process boundary, with a stand-in `gh` on PATH', () => {
    it('runs `gh api --method GET <path>` and parses the answer', () => {
        const dir = makeTestTmpDir('sssb-gh-get-')
        const { bin, log } = fakeGh(dir, { 'repos/a/b': { body: { default_branch: 'main' } } })
        expect(ghGet({ PATH: `${bin}:${PATH}` })('repos/a/b')).toEqual({ ok: true, json: { default_branch: 'main' } })
        expect(readFileSync(log, 'utf8')).toBe('api --method GET repos/a/b\n')
    })

    it('classifies a failure from what gh printed', () => {
        const dir = makeTestTmpDir('sssb-gh-get-fail-')
        const { bin } = fakeGh(dir, {
            'repos/a/signedout': { fail: 'To get started with GitHub CLI, please run:  gh auth login\n' },
            'repos/a/forbidden': {
                body: { message: 'Resource not accessible' },
                fail: 'gh: Resource not accessible (HTTP 403)\n',
            },
        })
        const gh = ghGet({ PATH: `${bin}:${PATH}` })
        expect(gh('repos/a/signedout')).toMatchObject({ ok: false, kind: 'auth' })
        expect(gh('repos/a/forbidden')).toMatchObject({ ok: false, kind: 'forbidden', http: 403 })
        expect(gh('repos/a/unknown')).toMatchObject({ ok: false, kind: 'not-found', http: 404 })
    })

    it('says gh is not installed when there is none on PATH', () => {
        const dir = makeTestTmpDir('sssb-gh-get-missing-')
        mkdirSync(path.join(dir, 'empty'))
        expect(ghGet({ PATH: path.join(dir, 'empty') })('repos/a/b')).toEqual({
            ok: false,
            kind: 'missing',
            http: null,
            message: 'gh is not installed',
        })
    })
})

describe('settingsReports: everything, read from a workspace and a machine', () => {
    function workspace(prefix: string, origin: string | null) {
        const dir = makeTestTmpDir(prefix)
        const root = path.join(dir, 'ws')
        mkdirSync(path.join(root, '.claude'), { recursive: true })
        if (origin !== null) {
            spawnSync('git', ['init', '-q', root])
            spawnSync('git', ['-C', root, 'remote', 'add', 'origin', origin])
        }
        writeFileSync(
            path.join(root, '.claude', 'settings.json'),
            JSON.stringify({ enabledPlugins: { 'sssb@sssb': true } }),
        )
        return { dir, root }
    }
    const workflows = [
        { file: 'w.yml', text: 'uses: safeinsights/sssb/.github/workflows/app-checks.yml@' + 'd'.repeat(40) },
    ]
    const answers = {
        'repos/acme-org/acme': { body: { default_branch: 'main', private: true, owner: { type: 'Organization' } } },
        'repos/acme-org/acme/rules/branches/main?per_page=100': { body: ruleset(REQUIRED_CHECK) },
        'repos/acme-org/acme/private-vulnerability-reporting': { body: { enabled: false } },
        'orgs/acme-org/actions/permissions': { body: { enabled: true, allowed_actions: 'all' } },
        'repos/acme-org/acme/actions/permissions': { body: { enabled: true, allowed_actions: 'all' } },
    }

    it('reads the origin remote, asks GitHub with GETs only, and reads the plugin record of CLAUDE_CONFIG_DIR', () => {
        const { dir, root } = workspace('sssb-settings-', 'git@github.com:Acme-Org/acme.git')
        const { bin, log } = fakeGh(dir, answers)
        const config = path.join(dir, 'claude')
        mkdirSync(path.join(config, 'plugins'), { recursive: true })
        writeFileSync(
            path.join(config, 'plugins', 'installed_plugins.json'),
            JSON.stringify({
                version: 2,
                plugins: { 'sssb@sssb': [{ scope: 'project', projectPath: root, version: '0.2.0' }] },
            }),
        )
        const reports = settingsReports({
            root,
            env: { PATH: `${bin}:${PATH}`, CLAUDE_CONFIG_DIR: config },
            workflows,
            kitRepository: 'safeinsights/sssb',
        })
        expect(reports.map(({ status, title }) => `${status} ${title}`)).toEqual([
            'ok github: sssb / all-checks is a required check on main (a ruleset requires it)',
            expect.stringMatching(/^report github: private vulnerability reporting is off/),
            "ok github: this private repository can call SSSB's reusable workflow: yes",
            'ok claude plugin: sssb@sssb is installed',
        ])
        const calls = readFileSync(log, 'utf8').trim().split('\n')
        expect(calls.length).toBeGreaterThan(5)
        for (const call of calls) expect(call).toMatch(/^api --method GET [\w/%.?=-]+$/)
    })

    it('reports not-required, and a plugin this machine does not have, without failing anything', () => {
        const { dir, root } = workspace('sssb-settings-not-', 'https://github.com/acme-org/acme')
        const { bin } = fakeGh(dir, {
            ...answers,
            'repos/acme-org/acme': { body: { default_branch: 'main', private: false, owner: { type: 'User' } } },
            'repos/acme-org/acme/rules/branches/main?per_page=100': { body: [] },
            'repos/acme-org/acme/branches/main/protection/required_status_checks': {
                body: { message: 'Branch not protected' },
                fail: 'gh: Branch not protected (HTTP 404)\n',
            },
        })
        const reports = settingsReports({
            root,
            env: { PATH: `${bin}:${PATH}`, CLAUDE_CONFIG_DIR: path.join(dir, 'no-claude') },
            workflows,
            kitRepository: 'safeinsights/sssb',
        })
        expect(reports.map(({ status }) => status)).toEqual(['report', 'report', 'report'])
        expect(reports[0]?.title).toMatch(/is a required check on main: it is not \(reported, not failed:/)
        expect(reports[2]?.title).toMatch(
            /^claude plugin: sssb@sssb is enabled by .* but not installed: this machine has no plugin install record/,
        )
    })

    it('says "not checked" when gh is signed out, and still reports the plugin', () => {
        const { dir, root } = workspace('sssb-settings-signedout-', 'https://github.com/acme-org/acme.git')
        const { bin } = fakeGh(dir, {
            'repos/acme-org/acme': { fail: 'To get started with GitHub CLI, please run:  gh auth login\n' },
        })
        const reports = settingsReports({
            root,
            env: { PATH: `${bin}:${PATH}`, CLAUDE_CONFIG_DIR: path.join(dir, 'no-claude') },
            workflows,
            kitRepository: 'safeinsights/sssb',
        })
        expect(reports[0]).toEqual({
            status: 'report',
            title: 'github settings of acme-org/acme: not checked: gh is not signed in (run `gh auth login`)',
        })
        expect(reports).toHaveLength(2)
    })

    it('says "not checked" when the workspace has no GitHub origin, and asks gh nothing', () => {
        for (const origin of [null, 'https://gitlab.com/acme-org/acme.git']) {
            const { dir, root } = workspace('sssb-settings-noorigin-', origin)
            const { bin, log } = fakeGh(dir, answers)
            const reports = settingsReports({ root, env: { PATH: `${bin}:${PATH}` }, workflows, kitRepository: null })
            expect(reports[0]?.title).toMatch(
                /^github settings: not checked: the workspace has no `origin` remote on github\.com/,
            )
            expect(readFileSync(log, 'utf8')).toBe('')
        }
    })

    it('is skipped in CI, with a line that says so, and asks gh nothing', () => {
        const { dir, root } = workspace('sssb-settings-ci-', 'https://github.com/acme-org/acme.git')
        const { bin, log } = fakeGh(dir, answers)
        const reports = settingsReports({
            root,
            env: { PATH: `${bin}:${PATH}`, CI: 'true' },
            workflows,
            kitRepository: null,
        })
        expect(reports).toHaveLength(1)
        expect(reports[0]).toMatchObject({ status: 'report' })
        expect(reports[0]?.title).toMatch(/^github settings and plugin install: not checked: CI is set/)
        expect(readFileSync(log, 'utf8')).toBe('')
    })

    it('never throws: a record it cannot read is one line, and the GitHub lines are still there', () => {
        const { dir, root } = workspace('sssb-settings-unreadable-', 'https://github.com/acme-org/acme.git')
        const { bin } = fakeGh(dir, answers)
        const config = path.join(dir, 'claude')
        // A directory where the record should be: reading it throws EISDIR.
        mkdirSync(path.join(config, 'plugins', 'installed_plugins.json'), { recursive: true })
        const reports = settingsReports({
            root,
            env: { PATH: `${bin}:${PATH}`, CLAUDE_CONFIG_DIR: config },
            workflows,
            kitRepository: 'safeinsights/sssb',
        })
        expect(reports).toHaveLength(4)
        expect(reports[0]?.status).toBe('ok')
        expect(reports[3]).toMatchObject({
            status: 'report',
            title: expect.stringMatching(/^claude plugin: not checked: EISDIR/),
        })
    })

    it('has no plugin line for a workspace that enables none', () => {
        const { dir, root } = workspace('sssb-settings-noplugin-', null)
        writeFileSync(path.join(root, '.claude', 'settings.json'), '{}')
        const { bin } = fakeGh(dir, answers)
        const reports = settingsReports({ root, env: { PATH: `${bin}:${PATH}` }, workflows, kitRepository: null })
        expect(reports.map(({ title }) => title)).toEqual([expect.stringMatching(/^github settings: not checked/)])
    })
})

describe('originRepository', () => {
    it('is the owner/name of a GitHub origin, lowercased, else null', () => {
        const dir = makeTestTmpDir('sssb-origin-')
        spawnSync('git', ['init', '-q', dir])
        expect(originRepository(dir)).toBeNull()
        spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/Acme/App.git'])
        expect(originRepository(dir)).toBe('acme/app')
    })
})
