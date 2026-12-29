import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NotificationKind } from '../core/notifications'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoWorld, DemoWorldOptions } from './contracts'
import { useDemoWorld } from './world'

/**
 * The static demo's notices (safeinsights/sssb#1318): who is told, when two tenants hold a team of one slug, and when
 * a notice is dated once the world's clock has moved. Ada (`fixture-lead`) and Bo (`fixture-hand`) manage `depot` in
 * `harbor`; Di is the operator. Tess and Uma below are `lakeside`'s own `depot` admin and operator. Both tenants have a
 * `loft` team, `lakeside`'s listed first, so that `findOrg` answers it while `harbor` is on screen; Lee is in it.
 */

const TWINS = vi.hoisted(() =>
    [
        { id: 'fixture-twin', name: 'Tess Twin', email: 'tess.twin@example.test', orgSlug: 'depot' },
        { id: 'fixture-twin-steward', name: 'Uma Twin', email: 'uma.twin@example.test', orgSlug: 'steward' },
        { id: 'fixture-twin-loft', name: 'Lee Twin', email: 'lee.twin@example.test', orgSlug: 'loft' },
    ].map(({ orgSlug, ...person }) => ({
        ...person,
        locale: 'en',
        tenantSlug: 'lakeside',
        memberships: [{ orgSlug, role: 'admin' }],
        restricted: false,
    })),
)

vi.mock('@sssb/app-config/seed', async (importOriginal) => {
    const seed = await importOriginal<typeof import('@sssb/app-config/seed')>()
    return {
        ...seed,
        people: [...seed.people, ...TWINS],
        organizations: [
            ...seed.organizations,
            { slug: 'depot', name: 'Lakeside Depot', tenantSlug: 'lakeside' },
            { slug: 'loft', name: 'Lakeside Loft', tenantSlug: 'lakeside' },
            { slug: 'loft', name: 'Harbor Loft', tenantSlug: 'harbor' },
        ],
        findOrg: (slug: string) =>
            slug === 'loft' ? { slug, name: 'Lakeside Loft', tenantSlug: 'lakeside' } : seed.findOrg(slug),
        jobSchedules: [
            {
                tenantSlug: 'lakeside',
                orgSlug: 'depot',
                kind: 'digest-email',
                spec: { type: 'daily', atUtcHour: 2, atUtcMinute: 0 },
                createdBy: 'seed',
            },
        ],
    }
})

const DAY_MS = 86_400_000
const NOW = new Date('2026-12-20T12:00:00Z')

async function renderWorld(options: DemoWorldOptions = {}): Promise<{ current: DemoWorld }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: DemoWorld }
    function Probe() {
        result.current = useDemoWorld(options)
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Probe />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.useRealTimers()
})

function fakeNow() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW.getTime())
}

const told = (world: DemoWorld, kind: NotificationKind) =>
    world.notifications
        .filter((n) => n.kind === kind)
        .map((n) => n.recipientPersonId)
        .sort()

const PAYLOAD = { jobId: 'job-1', jobKind: 'sweep-dockets', status: 'completed' as const }
const INVITED = { email: 'new.hand@example.test', role: 'member' as const, orgName: 'Depot' }
const READY = { requestId: 'request-1', expiresAt: '2026-12-27T12:00:00.000Z' }

describe('a notice stays in its tenant', () => {
    it('tells the admins of the team on screen, and of another tenant only when the call names it', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.notifyAdminsOf('depot', 'job.completed', PAYLOAD))
        expect(told(world.current, 'job.completed')).toEqual(['fixture-hand', 'fixture-lead'])

        act(() => world.current.notifyAdminsOf('depot', 'org.invited', INVITED, undefined, { tenantSlug: 'lakeside' }))
        expect(told(world.current, 'org.invited')).toEqual(['fixture-twin'])
    })

    it("tells a member only in the call's tenant, by the screen's when it names none", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.notifyMemberOf('depot', 'fixture-twin', 'job.completed', PAYLOAD))
        expect(told(world.current, 'job.completed')).toEqual([])
        act(() =>
            world.current.notifyMemberOf('depot', 'fixture-twin', 'job.completed', PAYLOAD, undefined, {
                tenantSlug: 'lakeside',
            }),
        )
        expect(told(world.current, 'job.completed')).toEqual(['fixture-twin'])
    })

    it("tells an invitation to the inviter's own tenant's team", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-twin'))
        await act(async () => world.current.sendInvite({ email: 'new.twin@example.test', role: 'member' }))
        // The inviter is lakeside's only depot admin and is not told of their own; harbor's are not either.
        expect(told(world.current, 'org.invited')).toEqual([])

        act(() => world.current.signIn('fixture-lead'))
        await act(async () => world.current.sendInvite({ email: 'new.hand@example.test', role: 'member' }))
        expect(told(world.current, 'org.invited')).toEqual(['fixture-hand'])
    })

    it('tells a team only another tenant has by its slug alone, signed in or not', async () => {
        const world = await renderWorld()
        act(() => world.current.notifyMemberOf('wharf', 'fixture-limited', 'job.completed', PAYLOAD))
        expect(told(world.current, 'job.completed')).toEqual(['fixture-limited'])
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.notifyMemberOf('wharf', 'fixture-limited', 'org.invited', INVITED))
        expect(told(world.current, 'org.invited')).toEqual(['fixture-limited'])
    })

    it("tells a job's own team at its end, whichever tenant started it", async () => {
        const harbor = await renderWorld()
        act(() => harbor.current.signIn('fixture-lead'))
        act(() => harbor.current.startJob('export-dockets'))
        expect(told(harbor.current, 'job.completed')).toEqual(['fixture-hand', 'fixture-lead'])

        const lakeside = await renderWorld()
        act(() => lakeside.current.signIn('fixture-twin'))
        act(() => lakeside.current.startJob('export-dockets'))
        expect(told(lakeside.current, 'job.completed')).toEqual(['fixture-twin'])
    })

    it("tells the job's tenant from onJobCompleted, whichever tenant is on screen", async () => {
        const world = await renderWorld({
            onJobCompleted: (job, { notifyMemberOf, notifyAdminsOf }) => {
                notifyMemberOf(job.orgSlug!, 'fixture-hand', 'org.invited', INVITED)
                notifyAdminsOf(job.orgSlug!, 'personal-data.export-ready', READY)
            },
        })
        act(() => world.current.setFeatureFlag('jobs-held', true))
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.startJob('export-dockets'))
        act(() => world.current.signIn('fixture-twin'))
        await act(async () => world.current.runPendingJobs())
        expect(told(world.current, 'org.invited')).toEqual(['fixture-hand'])
        expect(told(world.current, 'personal-data.export-ready')).toEqual(['fixture-hand', 'fixture-lead'])
    })

    it("tells a preset step's team, before anyone on screen is in it", async () => {
        const world = await renderWorld({
            inboundHandlers: {
                support: () => ({ status: 'handled', actorUserId: 'fixture-hand', subjectId: 'docket-crane' }),
            },
            presetOperations: {
                'docket.flag': (_args, ctx) => {
                    ctx.notifyMemberOf('loft', 'fixture-twin-loft', 'org.invited', INVITED)
                    return {}
                },
            },
        })
        let settled: boolean | undefined
        await act(async () => {
            void world.current.applyPreset('busy-harbor').then((value) => (settled = value))
        })
        for (let tick = 0; tick < 50 && settled === undefined; tick += 1) {
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0))
            })
        }
        expect(told(world.current, 'org.invited')).toContain('fixture-twin-loft')
    })

    it("tells a held erasure's own tenant's team admins and operators, and no other's", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-crew'))
        await act(async () => world.current.personalData.requestErase('cy.rigger@example.test'))
        const requestId = world.current.personalData.selfView?.erase?.requestId ?? ''
        act(() => world.current.signIn('fixture-steward'))
        await act(async () => world.current.personalData.approve(requestId))
        expect(told(world.current, 'personal-data.erasure-held')).toEqual(['fixture-hand', 'fixture-lead'])
    })

    it("sends a team's digest to its own tenant's admin", async () => {
        fakeNow()
        const world = await renderWorld()
        act(() => world.current.clock.advance(DAY_MS))
        expect(world.current.mail.all.map((mail) => [mail.to, mail.subject])).toEqual([
            ['tess.twin@example.test', expect.stringContaining('Lakeside Depot')],
        ])
    })
})

describe("a notice is dated by the world's clock", () => {
    it('dates the bell, the mail and the text after an advance, and a job the advance ran', async () => {
        fakeNow()
        const world = await renderWorld({
            teamSchedules: { 'sweep-dockets': { type: 'daily', atUtcHour: 3, atUtcMinute: 0 } },
        })
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.clock.advance(30 * DAY_MS))
        // The notice of the sweep the advance ran, raised before the clock's new offset had settled.
        const swept = world.current.notifications.find((n) => n.recipientPersonId === 'fixture-lead')!
        const later = new Date(NOW.getTime() + 30 * DAY_MS).toISOString()
        expect(swept.createdAt).toBe(later)

        act(() => world.current.notifyMemberOf('depot', 'fixture-lead', 'org.invited', INVITED))
        expect(world.current.notifications.find((n) => n.kind === 'org.invited')?.createdAt).toBe(later)
        act(() => world.current.markNotificationsRead())
        expect(world.current.notifications.find((n) => n.kind === 'org.invited')?.readAt).toBe(later)
        expect(world.current.mail.all[0]?.at).toBe(later)
        expect(world.current.smsMessages[0]?.at).toBe(later)

        act(() => world.current.clock.reset())
        act(() => world.current.notifyMemberOf('depot', 'fixture-lead', 'org.invited', INVITED))
        expect(world.current.smsMessages[0]?.at).toBe(NOW.toISOString())
    })

    it('reads mail as seen after the clock is reset, and new mail as unread', async () => {
        fakeNow()
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        const unread = () => world.current.people.find((p) => p.key === 'person:fixture-lead')!.unreadMail
        const notify = () => act(() => world.current.notifyMemberOf('depot', 'fixture-lead', 'org.invited', INVITED))

        act(() => world.current.clock.advance(30 * DAY_MS))
        notify()
        act(() => world.current.clock.reset())
        expect(unread()).toBe(1)
        act(() => world.current.mail.markSeen())
        expect(unread()).toBe(0)
        expect(world.current.mail.scoped.map((mail) => mail.unread)).toEqual([false])

        // Dated before the mail already seen, and new all the same.
        notify()
        expect(unread()).toBe(1)
        expect(world.current.mail.scoped.map((mail) => mail.unread)).toEqual([true, false])
    })
})
