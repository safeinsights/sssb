import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { fakeGhPr } from '../support/fake-gh-pr'

/**
 * `.github/workflows/retarget.yml` and `.github/scripts/retarget.sh` (docs/decisions/2026-12-21-int-pr-retarget.md,
 * safeinsights/sssb#1090). A pull request into an integration branch takes the fast path, where `adoption-probe` and
 * `pack-and-consume` only say they skipped, and GitHub runs no `pull_request` workflow when its base changes, so one
 * retargeted at `main` with no push would keep those passes. The workflow runs on `edited` and reports under the two
 * required names only on a base change. The ways of getting it wrong, each held below: a job that reports under a
 * required name on a title or body edit (any edit would then post a pass), a job with an `if` (a skipped job is a pass,
 * and shows its name unevaluated), a push that starts it (a stray check of a required name on every pushed commit), a
 * concurrency group (an edit cancelling the pull request's real run, or a retarget's), and a script that passes a base
 * that is not an integration branch.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const text = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')

type Step = { name?: string; run?: string; uses?: string; if?: string; env?: Record<string, string> }
type Job = {
    name?: string
    if?: string
    'runs-on'?: string
    'timeout-minutes'?: number
    permissions?: Record<string, string>
    steps?: Step[]
}
type Workflow = {
    name: string
    on: unknown
    permissions?: unknown
    concurrency?: unknown
    jobs: Record<string, Job>
}
const retarget = parse(text('.github/workflows/retarget.yml')) as Workflow
const checks = parse(text('.github/workflows/checks.yml')) as Workflow

/** The two required checks with an integration fast path in checks.yml: the ones a retarget must not carry over. */
const FAST = Object.entries(checks.jobs)
    .filter(([, job]) => (job.steps ?? []).some((step) => step.run === 'bash .github/scripts/int-pr.sh'))
    .map(([id]) => id)

describe('retarget.yml', () => {
    it('covers exactly the jobs of checks.yml that have the integration fast path, under their names', () => {
        expect(FAST).toEqual(['adoption-probe', 'pack-and-consume'])
        expect(Object.keys(retarget.jobs)).toEqual(FAST)
        for (const id of FAST) expect(checks.jobs[id]).not.toHaveProperty('name')
    })

    it('starts on a pull request `edited` and nothing else: no push, no other activity', () => {
        expect(retarget.on).toEqual({ pull_request: { types: ['edited'] } })
        // A push run would put a check of a required name on every pushed commit, beside the pull request's real one.
        expect(JSON.stringify(retarget.on)).not.toContain('push')
    })

    // A title edit must not post a pass under a required name: a base-less edit is named something no ruleset requires.
    it.each(FAST)('%s is under its required name only for a base change', (id) => {
        expect(retarget.jobs[id]!.name).toBe(`\${{ github.event.changes.base && '${id}' || 'edit (base unchanged)' }}`)
    })

    // A job whose `if` is false reports a check concluded skipped, which satisfies a required check, and GitHub shows
    // a skipped job's name unevaluated.
    it('has no condition anywhere: a skipped job would be a pass, and would hold its name unevaluated', () => {
        for (const [id, job] of Object.entries(retarget.jobs)) {
            expect(job, id).not.toHaveProperty('if')
            for (const step of job.steps ?? []) expect(step, id).not.toHaveProperty('if')
            for (const step of job.steps ?? []) expect(step, id).not.toHaveProperty('continue-on-error')
        }
        expect(JSON.stringify(retarget)).not.toMatch(/continue-on-error/)
    })

    // A `shell:` or `defaults.run.shell` of `true {0}` would turn the script's verdict green with every other case here
    // still passing: nothing may change how the step runs, and the job is the checkout and the script alone.
    it('changes nothing about how the script runs, and has no other step', () => {
        expect(retarget).not.toHaveProperty('defaults')
        for (const [id, job] of Object.entries(retarget.jobs)) {
            expect(job, id).not.toHaveProperty('defaults')
            expect(Object.keys(job).sort(), id).toEqual(['name', 'permissions', 'runs-on', 'steps', 'timeout-minutes'])
            expect(
                job.steps!.map((step) => step.uses?.replace(/@.*$/, '') ?? step.run),
                id,
            ).toEqual(['actions/checkout', 'bash .github/scripts/retarget.sh'])
            for (const step of job.steps!) expect(step, id).not.toHaveProperty('shell')
        }
    })

    it('runs the script with the event, the base now and the base before, as environment', () => {
        for (const [id, job] of Object.entries(retarget.jobs)) {
            const last = job.steps!.at(-1)!
            expect(last.run, id).toBe('bash .github/scripts/retarget.sh')
            expect(last.env, id).toEqual({
                EVENT_NAME: '${{ github.event_name }}',
                BASE_CHANGED: '${{ github.event.changes.base != null }}',
                BASE_REF: '${{ github.base_ref }}',
                BASE_FROM: '${{ github.event.changes.base.ref.from }}',
                PR_NUMBER: '${{ github.event.pull_request.number }}',
                REPO: '${{ github.repository }}',
                GH_TOKEN: '${{ github.token }}',
            })
        }
    })

    // checks.yml's group cancels a pull request's older run; sharing it would let an edit cancel the real run. And a
    // group of its own would let a title edit seconds after a retarget cancel the retarget's run (a cancelled check is
    // no pass: the pull request would then wait for a push).
    it('has no concurrency group, so an edit cancels neither the real run nor another edit', () => {
        expect(retarget).not.toHaveProperty('concurrency')
        for (const job of Object.values(retarget.jobs)) expect(job).not.toHaveProperty('concurrency')
        expect(checks.concurrency).toBeDefined()
    })

    it('reads the checkout and the pull request, writes nothing, and bounds each job', () => {
        expect(retarget.permissions).toEqual({})
        for (const [id, job] of Object.entries(retarget.jobs)) {
            expect(job.permissions, id).toEqual({ contents: 'read', 'pull-requests': 'read' })
            expect(job['timeout-minutes'], id).toBeGreaterThan(0)
        }
    })
})

describe('retarget.sh', () => {
    // `current` is what the API says the pull request's base is now: the base the edit set, unless a case says otherwise.
    const run = (env: Record<string, string>, current: string | null = env['BASE_REF'] ?? '') => {
        const result = spawnSync('bash', [path.join(ROOT, '.github/scripts/retarget.sh')], {
            // The runner's environment, with the script's inputs only as each case gives them.
            env: {
                ...process.env,
                ...fakeGhPr(current),
                EVENT_NAME: 'pull_request',
                BASE_CHANGED: '',
                BASE_REF: '',
                BASE_FROM: '',
                GITHUB_OUTPUT: '',
                ...env,
            },
            encoding: 'utf8',
        })
        return { status: result.status, out: result.stdout, err: result.stderr }
    }

    it('does nothing on an edit that leaves the base alone', () => {
        for (const base of ['main', 'int-p2-wave7', 'integration']) {
            expect(run({ BASE_CHANGED: 'false', BASE_REF: base, BASE_FROM: '' }).status, base).toBe(0)
        }
    })

    // The point of the workflow: the passes this commit holds were a fast path's, and `main` takes no fast path.
    it.each([
        ['int-p2-wave7', 'main'],
        ['integration', 'main'],
        ['int-x', 'feature/y'],
        // A base the fast path never judged on its own: the pull request can still hold passes judged on the old base.
        ['main', 'release'],
    ])('fails a base moved from %s to %s, asking for a push', (from, to) => {
        const result = run({ BASE_CHANGED: 'true', BASE_REF: to, BASE_FROM: from })
        expect(result.status).toBe(1)
        expect(result.out).toMatch(/^::error::.*Push a commit/m)
        expect(result.out).toContain(`from ${from} to ${to}`)
    })

    it.each([
        ['main', 'int-p2-wave7'],
        ['int-a', 'int-b'],
        ['main', 'integration'],
    ])('passes a base moved from %s to %s, where the fast path applies as to any pull request into it', (from, to) => {
        const result = run({ BASE_CHANGED: 'true', BASE_REF: to, BASE_FROM: from })
        expect(result.status).toBe(0)
        expect(result.out).toContain(`from ${from} to ${to}`)
    })

    // int-pr.sh's own rule, case and slash included: the script cannot be laxer than the one that skips.
    it.each(['INT-x', 'Integration', 'int-a/b', 'feature/int-x', 'xint-1', 'integrations', ''])(
        'fails a base moved from int-x to %j, which is no integration branch',
        (to) => {
            expect(run({ BASE_CHANGED: 'true', BASE_REF: to, BASE_FROM: 'int-x' }).status).toBe(1)
        },
    )

    // The job's name and this script read one condition (BASE_CHANGED); a base change whose `from` is missing is
    // still judged, on the new base, never waved through.
    it('judges a base change by the new base even when the old one is missing', () => {
        expect(run({ BASE_CHANGED: 'true', BASE_REF: 'main', BASE_FROM: '' }).status).toBe(1)
        expect(run({ BASE_CHANGED: 'true', BASE_REF: 'int-x', BASE_FROM: '' }).status).toBe(0)
        // Anything but `true` is no base change; the old base alone does not make it one.
        expect(run({ BASE_CHANGED: '', BASE_REF: 'main', BASE_FROM: 'int-x' }).status).toBe(0)
    })

    // A re-run reuses its event: a passing run re-run after the pull request was retargeted again posts newer passes
    // unless the current base is read (docs/decisions/2026-12-28-retarget-live-proof.md).
    it.each([
        ['main', 'main'],
        ['unreadable: the API fails', null],
        ['unreadable: the API answers nothing', ''],
    ])('fails a re-run of a pass into int-x when the base now is %s', (_label, current) => {
        const result = run({ BASE_CHANGED: 'true', BASE_REF: 'int-x', BASE_FROM: 'main' }, current)
        expect(result.status).toBe(1)
        expect(result.out).toMatch(/^::error::.*Push a commit/m)
    })

    // Only a narrowing: a re-run of a failure stays a failure however the pull request moved since.
    it('fails a re-run of a failure into main when the base is an integration branch again', () => {
        expect(run({ BASE_CHANGED: 'true', BASE_REF: 'main', BASE_FROM: 'int-x' }, 'int-x').status).toBe(1)
    })

    it('fails when the event is not a pull request', () => {
        expect(run({ EVENT_NAME: 'push', BASE_CHANGED: 'true', BASE_REF: 'int-x', BASE_FROM: 'main' }).status).toBe(1)
        expect(run({ EVENT_NAME: '', BASE_CHANGED: 'true', BASE_REF: 'int-x', BASE_FROM: 'main' }).status).toBe(1)
    })
})
