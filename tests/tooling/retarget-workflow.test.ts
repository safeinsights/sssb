import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { fakeGhPr, type PullRequestFacts } from '../support/fake-gh-pr'

/**
 * `.github/workflows/retarget.yml` and `.github/scripts/retarget.sh` (docs/decisions/2026-12-21-int-pr-retarget.md and
 * 2026-12-28-retarget-live-proof.md, safeinsights/sssb#1090, #1189). A pull request into an integration branch takes the
 * fast path, where `adoption-probe` and `pack-and-consume` only say they skipped, and GitHub runs no `pull_request`
 * workflow when its base changes, so one retargeted at `main` with no push would keep those passes. The workflow judges
 * that on every edit, under the two required names: of a workflow's runs on a commit GitHub counts only the latest one's
 * checks, so a run that reported under other names would drop an earlier run's failure. The ways of getting it wrong,
 * each held below: a job that reports under another name on some edit, a job with an `if` (a skipped job is a pass), a
 * push that starts it (a stray check of a required name on every pushed commit), a concurrency group, and a script that
 * passes a commit whose passes were judged on another base.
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

    // A computed name is what let a title edit drop a retarget's failure: each job is its id on every edit.
    it.each(FAST)('%s reports under its required name on every edit: no `name` of its own', (id) => {
        expect(retarget.jobs[id]).not.toHaveProperty('name')
    })

    // A job whose `if` is false reports a check concluded skipped, which satisfies a required check.
    it('has no condition anywhere: a skipped job would be a pass', () => {
        for (const [id, job] of Object.entries(retarget.jobs)) {
            expect(job, id).not.toHaveProperty('if')
            for (const step of job.steps ?? []) expect(step, id).not.toHaveProperty('if')
        }
        expect(JSON.stringify(retarget)).not.toMatch(/continue-on-error/)
    })

    // A `shell:` or `defaults.run.shell` of `true {0}` would turn the script's verdict green with every other case here
    // still passing: nothing may change how the step runs, and the job is the checkout and the script alone.
    it('changes nothing about how the script runs, and has no other step', () => {
        expect(retarget).not.toHaveProperty('defaults')
        for (const [id, job] of Object.entries(retarget.jobs)) {
            expect(job, id).not.toHaveProperty('defaults')
            expect(Object.keys(job).sort(), id).toEqual(['permissions', 'runs-on', 'steps', 'timeout-minutes'])
            expect(
                job.steps!.map((step) => step.uses?.replace(/@.*$/, '') ?? step.run),
                id,
            ).toEqual(['actions/checkout', 'bash .github/scripts/retarget.sh'])
            for (const step of job.steps!) expect(step, id).not.toHaveProperty('shell')
        }
    })

    it('runs the script with the pull request, its base and its head, as environment', () => {
        for (const [id, job] of Object.entries(retarget.jobs)) {
            const last = job.steps!.at(-1)!
            expect(last.run, id).toBe('bash .github/scripts/retarget.sh')
            expect(last.env, id).toEqual({
                EVENT_NAME: '${{ github.event_name }}',
                BASE_REF: '${{ github.base_ref }}',
                BASE_CHANGED: '${{ github.event.changes.base != null }}',
                PR_NUMBER: '${{ github.event.pull_request.number }}',
                REPO: '${{ github.repository }}',
                HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
                HEAD_REF: '${{ github.event.pull_request.head.ref }}',
                HEAD_REPO: '${{ github.event.pull_request.head.repo.full_name }}',
                GH_TOKEN: '${{ github.token }}',
            })
        }
    })

    // checks.yml's group cancels a pull request's older run; sharing it would let an edit cancel the real run.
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
    const HEAD = 'a'.repeat(40)
    const at = (time: string) => `2026-12-28T${time}Z`
    const changed = (time: string, event = 'base_ref_changed') => ({ event, created_at: at(time) })
    const pushed = (time: string, after = HEAD) => ({ after, timestamp: at(time) })
    /** A run of the script for a pull request with these facts; `eventBase` is the base the run's event carries. */
    const run = (facts: PullRequestFacts, env: Record<string, string> = {}, eventBase = facts.base ?? 'main') => {
        const result = spawnSync('bash', [path.join(ROOT, '.github/scripts/retarget.sh')], {
            // The runner's environment, with the script's inputs only as each case gives them.
            env: {
                ...process.env,
                ...fakeGhPr(facts),
                EVENT_NAME: 'pull_request',
                BASE_REF: eventBase,
                BASE_CHANGED: 'false',
                GITHUB_OUTPUT: '',
                ...env,
            },
            encoding: 'utf8',
        })
        return { status: result.status, out: result.stdout, err: result.stderr }
    }
    const expectFailed = (result: ReturnType<typeof run>) => {
        expect(result.status, result.out + result.err).toBe(1)
        expect(result.out).toMatch(/^::error::.*Push a commit/m)
    }
    const expectPassed = (result: ReturnType<typeof run>) => expect(result.status, result.out + result.err).toBe(0)

    it.each(['int-p2-wave7', 'integration'])('passes a pull request into %s, whatever its history', (base) => {
        expectPassed(run({ base, timeline: [changed('06:00:00')], activity: null }))
    })

    // A title edit on an ordinary pull request into main: nothing to distrust.
    it('passes a pull request whose base never changed', () => {
        expectPassed(run({ base: 'main', timeline: [{ event: 'renamed', created_at: at('06:00:00') }] }))
    })

    // The retarget, and every edit after it until a push: the live gap was a title edit dropping the retarget's failure.
    it('fails a pull request retargeted since its head was pushed, on the retarget and on a later title edit', () => {
        const facts = { base: 'main', activity: [pushed('06:36:32')] }
        expectFailed(run({ ...facts, timeline: [changed('06:36:34')] }))
        expectFailed(
            run({ ...facts, timeline: [changed('06:36:34'), { event: 'renamed', created_at: at('06:40:00') }] }),
        )
    })

    // The history may not show the change the event is about yet: the event's own word is enough to fail it.
    it.each([
        ['none yet', []],
        ['only an older one, pushed after since', [changed('06:00:00')]],
    ])('fails the run of a base change whose history shows %s', (_label, timeline) => {
        const facts = { base: 'main', timeline, activity: [pushed('06:10:00')] }
        expectPassed(run(facts))
        expectFailed(run(facts, { BASE_CHANGED: 'true' }))
    })

    it('passes the run of a base change into an integration branch', () => {
        expectPassed(run({ base: 'int-x' }, { BASE_CHANGED: 'true' }))
    })

    it('passes once a commit is pushed after the base change', () => {
        expectPassed(run({ base: 'main', timeline: [changed('06:40:46')], activity: [pushed('06:40:47')] }))
    })

    // Which came first is not known.
    it('fails a push in the same second as the base change', () => {
        expectFailed(run({ base: 'main', timeline: [changed('06:42:03')], activity: [pushed('06:42:03')] }))
    })

    it('judges by the last base change, whichever order the timeline lists them in', () => {
        const activity = [pushed('06:10:00')]
        expectFailed(run({ base: 'main', timeline: [changed('06:20:00'), changed('06:05:00')], activity }))
        expectPassed(run({ base: 'main', timeline: [changed('06:09:00'), changed('06:05:00')], activity }))
    })

    it('counts a base change GitHub made itself', () => {
        const timeline = [changed('06:20:00', 'automatic_base_change_succeeded')]
        expectFailed(run({ base: 'main', timeline, activity: [pushed('06:10:00')] }))
    })

    it('judges the head commit by its own pushes: the last one of it, and no other commit', () => {
        const timeline = [changed('06:20:00')]
        // Pushed again after the change (forced back to it): checks.yml ran then.
        expectPassed(run({ base: 'main', timeline, activity: [pushed('06:10:00'), pushed('06:30:00')] }))
        expectFailed(
            run({ base: 'main', timeline, activity: [pushed('06:10:00'), pushed('06:30:00', 'b'.repeat(40))] }),
        )
        expectFailed(run({ base: 'main', timeline, activity: [] }))
    })

    // A re-run reuses its event: the base that run was started with may no longer be the pull request's.
    it('does not take the fast path on a re-run whose pull request has left the integration branch', () => {
        const facts = { base: 'main', timeline: [changed('06:20:00')], activity: [pushed('06:10:00')] }
        expectFailed(run(facts, {}, 'int-x'))
    })

    // int-pr.sh's own rule, case and slash included: the script cannot be laxer than the one that skips.
    it.each(['INT-x', 'Integration', 'int-a/b', 'feature/int-x', 'xint-1', 'integrations'])(
        'takes %j for no integration branch',
        (base) => {
            expectFailed(run({ base, timeline: [changed('06:20:00')], activity: [pushed('06:10:00')] }))
        },
    )

    const retargeted = { base: 'main', timeline: [changed('06:20:00')], activity: [pushed('06:30:00')] }
    it.each([
        ['the history cannot be read', { ...retargeted, timeline: null }, {}],
        ['the pushes cannot be read', { ...retargeted, activity: null }, {}],
        ['a base change has no time', { ...retargeted, timeline: [{ event: 'base_ref_changed' }] }, {}],
        ['there is no pull request number', retargeted, { PR_NUMBER: '' }],
        ['there is no head commit', retargeted, { HEAD_SHA: 'HEAD' }],
    ])('fails when %s', (_label, facts, env) => {
        expectPassed(run(retargeted))
        expectFailed(run(facts, env))
    })

    it('fails when the event is not a pull request', () => {
        for (const event of ['push', '']) {
            expect(run({ base: 'int-x' }, { EVENT_NAME: event }).status, event).toBe(1)
        }
    })
})
