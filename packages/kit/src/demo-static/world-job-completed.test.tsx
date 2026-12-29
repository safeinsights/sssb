import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEDULER_AUDIT_ACTOR } from '../core/audit'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoCompletedJob, DemoWorld, DemoWorldOptions } from './contracts'
import { useDemoWorld } from './world'

/**
 * `onJobCompleted` (safeinsights/sssb#1270): a composition root applies a job's effect to its own rows, which this world
 * never does, and records it under who really made it. The rows here are dockets of three harbor teams, `late` once the
 * nightly `sweep-dockets` has run.
 */

/** An admin in the other tenant of a team that has `depot`'s slug too. */
const TWIN = vi.hoisted(() => ({
    id: 'fixture-twin',
    name: 'Tess Twin',
    email: 'tess.twin@example.test',
    locale: 'en',
    tenantSlug: 'lakeside',
    memberships: [{ orgSlug: 'depot', role: 'admin' }],
    restricted: false,
}))
vi.mock('@sssb/app-config/seed', async (importOriginal) => {
    const seed = await importOriginal<typeof import('@sssb/app-config/seed')>()
    return { ...seed, people: [...seed.people, TWIN] }
})

const DAY_MS = 86_400_000
const NOW = new Date('2026-12-20T12:00:00Z')

interface Docket {
    id: string
    orgSlug: string
    late: boolean
}
const DOCKETS: Docket[] = [
    { id: 'd-depot', orgSlug: 'depot', late: false },
    { id: 'd-annex', orgSlug: 'annex', late: false },
]

interface Rendered {
    world: DemoWorld
    dockets: Docket[]
    /** Every call, in order, with the late dockets the callback read as it began. */
    calls: { job: DemoCompletedJob; lateBefore: string[] }[]
}

/** The composition root an app writes: its rows in state, its sweep in the callback, over the world's own names. */
async function renderApp(
    options: DemoWorldOptions = {},
    before: (job: DemoCompletedJob) => void = () => undefined,
    /** Runs as each commit lands, before the world's own effects. */
    committed: (world: DemoWorld) => void = () => undefined,
): Promise<Rendered> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const shown = { calls: [] } as unknown as Rendered
    function App() {
        const [dockets, setDockets] = useState(DOCKETS)
        const world = useDemoWorld({
            onReset: () => setDockets(DOCKETS),
            onJobCompleted: (job, { logAudit }) => {
                shown.calls.push({ job, lateBefore: dockets.filter((d) => d.late).map((d) => d.id) })
                before(job)
                if (job.kind !== 'sweep-dockets' || job.orgSlug === null) return
                const team = { tenantSlug: job.tenantSlug, orgSlug: job.orgSlug }
                const due = dockets.filter((docket) => docket.orgSlug === team.orgSlug && !docket.late)
                setDockets((rows) => rows.map((row) => (due.includes(row) ? { ...row, late: true } : row)))
                for (const { id } of due)
                    logAudit('docket.flagged', 'Docket', id, { ...team, actorUserId: SCHEDULER_AUDIT_ACTOR })
            },
            ...options,
        })
        useLayoutEffect(() => committed(world))
        shown.world = world
        shown.dockets = dockets
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <App />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    act(() => shown.world.signIn('fixture-lead'))
    return shown
}

const unmounts: Array<() => void> = []
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const NIGHTLY = { 'sweep-dockets': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 } } as const
const late = (app: Rendered) => app.dockets.filter((docket) => docket.late).map((docket) => docket.id)
const flagged = (app: Rendered) => app.world.auditEntries.filter((entry) => entry.action === 'docket.flagged')

describe("useDemoWorld's onJobCompleted", () => {
    it("applies a scheduled job's effect in each team, recorded as the scheduler's in the job's own team and time", async () => {
        const app = await renderApp({ teamSchedules: NIGHTLY })
        act(() => app.world.setActiveOrgSlug('depot'))
        act(() => app.world.clock.advance(DAY_MS))

        expect(late(app)).toEqual(['d-depot', 'd-annex'])
        const at = '2026-12-21T12:00:00.000Z'
        expect(flagged(app)).toEqual(
            expect.arrayContaining(
                ['depot', 'annex'].map((orgSlug) =>
                    expect.objectContaining({
                        actorUserId: 'system:scheduler',
                        subjectId: `d-${orgSlug}`,
                        tenantSlug: 'harbor',
                        orgSlug,
                        at,
                    }),
                ),
            ),
        )
        expect(flagged(app)).toHaveLength(2)
        const depot = app.calls.find(({ job }) => job.orgSlug === 'depot')!.job
        const row = app.world.jobs.find((job) => job.id === depot.jobId)!
        expect(row).toMatchObject({ kind: 'sweep-dockets', status: 'completed', orgSlug: 'depot' })
        expect(depot).toEqual({
            kind: 'sweep-dockets',
            jobId: row.id,
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            requestedBy: null,
            at,
        })
    })

    it('is called once for each job, not for each slot the clock passed, and again only for the next job', async () => {
        const app = await renderApp({ teamSchedules: NIGHTLY })
        const teams = app.world.schedules.length
        expect(teams).toBeGreaterThan(1)
        act(() => app.world.clock.advance(5 * DAY_MS))
        expect(app.calls).toHaveLength(teams)
        expect(app.world.jobs).toHaveLength(teams)
        expect(new Set(app.calls.map(({ job }) => job.jobId)).size).toBe(teams)
        act(() => app.world.clock.advance(DAY_MS))
        expect(app.calls).toHaveLength(2 * teams)
        expect(app.calls.at(-1)!.job.at).toBe('2026-12-26T12:00:00.000Z')
    })

    it('gives each call the rows the one before it left, in the order the jobs ended', async () => {
        const app = await renderApp({ teamSchedules: NIGHTLY })
        act(() => app.world.clock.advance(DAY_MS))
        const swept = app.calls.map(({ job }) => job.orgSlug)
        expect(swept.slice(0, 2)).toEqual(['depot', 'annex'])
        expect(app.calls[0]!.lateBefore).toEqual([])
        expect(app.calls[1]!.lateBefore).toEqual(['d-depot'])
        expect(app.calls[2]!.lateBefore).toEqual(['d-depot', 'd-annex'])
    })

    it("tells the managers of the team in the job's own tenant, not those of another tenant's team of that slug", async () => {
        const app = await renderApp({
            jobNotify: { 'export-dockets': 'never' },
            onJobCompleted: ({ jobId, kind, orgSlug }, { notifyAdminsOf }) =>
                notifyAdminsOf(orgSlug!, 'job.completed', { jobId, jobKind: kind, status: 'completed' }),
        })
        act(() => app.world.startJob('export-dockets'))
        expect(app.world.notifications.map((notice) => notice.recipientPersonId).sort()).toEqual([
            'fixture-hand',
            'fixture-lead',
        ])
    })

    it.each([
        ['admin' as const, 'fixture-lead'],
        ['staff' as const, 'fixture-hand'],
    ])("tells the team's %s alone when asked to", async (role, recipient) => {
        const app = await renderApp({
            jobNotify: { 'export-dockets': 'never' },
            onJobCompleted: ({ jobId, kind, orgSlug }, { notifyAdminsOf }) =>
                notifyAdminsOf(orgSlug!, 'job.completed', { jobId, jobKind: kind, status: 'completed' }, undefined, {
                    role,
                }),
        })
        act(() => app.world.startJob('export-dockets'))
        expect(app.world.notifications.map((notice) => notice.recipientPersonId)).toEqual([recipient])
    })

    it("queues a job's webhook event for its own team in its own tenant, not for the team on screen", async () => {
        const app = await renderApp({
            teamSchedules: NIGHTLY,
            onJobCompleted: ({ tenantSlug, orgSlug }, { enqueueWebhook }) =>
                enqueueWebhook('docket.filed', {
                    docketId: `${tenantSlug}/${orgSlug}`,
                    label: 'swept',
                    orgId: orgSlug!,
                }),
        })
        const register = (url: string) => act(() => app.world.createEndpoint({ url, eventKinds: ['docket.filed'] }))
        // The other tenant's team of `depot`'s slug, and the two of `harbor`'s own.
        act(() => app.world.signIn(TWIN.id))
        register('https://lakeside-depot.example.test/hook')
        act(() => app.world.signIn('fixture-lead'))
        act(() => app.world.setActiveOrgSlug('annex'))
        register('https://annex.example.test/hook')
        act(() => app.world.setActiveOrgSlug('depot'))
        register('https://depot.example.test/hook')

        act(() => app.world.clock.advance(DAY_MS))

        // Every job ran while `depot` was on screen, `annex`'s among them.
        expect(app.world.jobs.map((job) => `${job.tenantSlug}/${job.orgSlug}`)).toContain('harbor/annex')
        const url = (id: string) => app.world.endpoints.find((endpoint) => endpoint.id === id)!.url
        const queued = app.world.deliveries.map((d) => [
            url(d.endpointId),
            (d.payload as { docketId: string }).docketId,
        ])
        expect(queued.sort()).toEqual([
            ['https://annex.example.test/hook', 'harbor/annex'],
            ['https://depot.example.test/hook', 'harbor/depot'],
        ])
        // Lakeside's `depot` has no job of its own here, so it hears of none of harbor's.
        expect(app.world.endpoints).toHaveLength(3)
    })

    it('says who started a job a person did, and waits for one that is held', async () => {
        const app = await renderApp()
        act(() => app.world.setFeatureFlag('jobs-held', true))
        act(() => app.world.startJob('export-dockets'))
        expect(app.calls).toEqual([])
        act(() => app.world.runPendingJobs())
        expect(app.calls.map(({ job }) => job)).toEqual([
            expect.objectContaining({ kind: 'export-dockets', orgSlug: 'depot', requestedBy: 'fixture-lead' }),
        ])
    })

    it('is called once for a job run again through an old hold on the world', async () => {
        const app = await renderApp()
        act(() => app.world.setFeatureFlag('jobs-held', true))
        act(() => app.world.startJob('export-dockets'))
        const old = app.world
        act(() => old.runPendingJobs())
        act(() => old.runPendingJobs())
        expect(app.calls).toHaveLength(1)
    })

    it('is not called for an attempt that failed, and once when its retry completes', async () => {
        const app = await renderApp({
            jobRetry: { 'export-dockets': { attempts: 2, delaysMs: [60_000] } },
            jobOutcome: ({ attempt }) => (attempt === 1 ? { error: 'boom' } : undefined),
        })
        act(() => app.world.startJob('export-dockets'))
        expect(app.calls).toEqual([])
        act(() => app.world.clock.advance(60_000))
        const second = app.world.jobs.find((job) => job.attempt === 2)!
        expect(app.calls.map(({ job }) => job.jobId)).toEqual([second.id])
    })

    it('is called for a job an actor completes', async () => {
        const app = await renderApp()
        act(() => app.world.setFeatureFlag('jobs-held', true))
        act(() => app.world.startJob('export-dockets'))
        const driver = app.world.builderDriver([], () => undefined)
        const [build] = await driver.listBuilds()
        await act(async () => {
            await driver.deliver(build!)
        })
        expect(app.calls.map(({ job }) => job.jobId)).toEqual([build!.jobId])
    })

    it('is never called for a job a reset took away, even one that ended just before it', async () => {
        const app = await renderApp({ teamSchedules: NIGHTLY })
        act(() => {
            app.world.clock.advance(DAY_MS)
            void app.world.resetWorld()
        })
        expect(app.calls).toEqual([])
        expect(app.dockets).toEqual(DOCKETS)
        expect(flagged(app)).toEqual([])
        // The new world's own jobs are still told of.
        act(() => app.world.clock.advance(DAY_MS))
        expect(late(app)).toEqual(['d-depot', 'd-annex'])
    })

    it('is never called for a job a reset took away once the world had shown it completed', async () => {
        let reset = false
        const app = await renderApp({ teamSchedules: NIGHTLY }, undefined, (world) => {
            if (reset || !world.jobs.some((job) => job.status === 'completed')) return
            reset = true
            void world.resetWorld()
        })
        act(() => app.world.clock.advance(DAY_MS))
        expect(reset).toBe(true)
        expect(app.calls).toEqual([])
        expect(app.dockets).toEqual(DOCKETS)
    })

    it("drops the calls still to come when a call resets the world, as a preset's load does", async () => {
        let reset = false
        const app = await renderApp({ teamSchedules: NIGHTLY }, () => {
            if (reset) return
            reset = true
            void app.world.resetWorld()
        })
        act(() => app.world.clock.advance(DAY_MS))
        expect(app.calls).toHaveLength(1)
        expect(app.world.jobs).toEqual([])
    })

    it("lets a callback's error reach the page, and carries on: its job stays completed and the next calls come", async () => {
        const uncaught: unknown[] = []
        vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((task) => {
            try {
                task()
            } catch (error) {
                uncaught.push(error)
            }
        })
        const app = await renderApp({ teamSchedules: NIGHTLY }, (job) => {
            if (job.orgSlug === 'depot') throw new Error('no such docket')
        })
        act(() => app.world.clock.advance(DAY_MS))
        expect(uncaught).toEqual([new Error('no such docket')])
        expect(late(app)).toEqual(['d-annex'])
        expect(app.world.jobs.every((job) => job.status === 'completed')).toBe(true)
        expect(app.calls).toHaveLength(app.world.jobs.length)
    })
})

describe("useDemoWorld's logAudit", () => {
    it('records the signed-in person in the team on screen, or another actor in the team it is given', async () => {
        const app = await renderApp()
        act(() => app.world.setActiveOrgSlug('annex'))
        act(() => app.world.logAudit('docket.created', 'Docket', 'd-1'))
        act(() =>
            app.world.logAudit('docket.flagged', 'Docket', 'd-2', {
                actorUserId: SCHEDULER_AUDIT_ACTOR,
                tenantSlug: 'lakeside',
                orgSlug: 'wharf',
            }),
        )
        const [flag, created] = app.world.auditEntries
        expect(created).toMatchObject({ actorUserId: 'fixture-lead', tenantSlug: 'harbor', orgSlug: 'annex' })
        expect(flag).toMatchObject({ actorUserId: 'system:scheduler', tenantSlug: 'lakeside', orgSlug: 'wharf' })
    })
})
