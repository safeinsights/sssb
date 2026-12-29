import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider, useTimeZone } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { ProfileScreen, type ProfileValues } from './profile-screen'
import { JobTimeline } from './job-timeline'
import { AcceptancesSection } from './agreements/acceptances-section'
import { AuditListScreen } from './audit-list-screen'
import { DisplayTimeZoneProvider, useDisplayTimeZone, useFormatInstant } from './time-zone'
import { WebhookDeliveriesCard } from './webhook-endpoints-card'

/**
 * The display zone reaches SSSB's screens through `DisplayTimeZoneProvider`: the server's zone as given, and, for a
 * person who chose their browser's, the browser's once the page is live, never in the server's markup (which would
 * not match the first client render).
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
})

// A zone no test machine runs in, so the browser's own zone is never mistaken for it.
const SERVER_ZONE = 'Pacific/Chatham'
const runtimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

function Probe() {
    const shown = [useDisplayTimeZone() ?? 'unset', useTimeZone()].join('|')
    return <span data-testid="probe">{shown}</span>
}

function tree(props: { timeZone: string | undefined; browser?: boolean }) {
    return (
        <NextIntlClientProvider locale="en" messages={enFramework} timeZone="UTC">
            <DisplayTimeZoneProvider {...props}>
                <Probe />
            </DisplayTimeZoneProvider>
        </NextIntlClientProvider>
    )
}

async function hydrate(props: { timeZone: string | undefined; browser?: boolean }) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    container.innerHTML = renderToString(tree(props))
    const serverText = container.textContent
    document.body.append(container)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let root: ReturnType<typeof hydrateRoot> | undefined
    await act(async () => {
        root = hydrateRoot(container, tree(props), { onRecoverableError: (error) => console.error(error) })
    })
    unmounts.push(() => root!.unmount())
    const hydrationErrors = errors.mock.calls.length
    errors.mockRestore()
    return { serverText, liveText: container.textContent, hydrationErrors }
}

describe('the display time zone provider', () => {
    it("gives the server's zone to SSSB's screens, and leaves next-intl's as its provider set it", async () => {
        const { serverText, liveText, hydrationErrors } = await hydrate({ timeZone: SERVER_ZONE })
        expect(serverText).toBe(`${SERVER_ZONE}|UTC`)
        expect(liveText).toBe(`${SERVER_ZONE}|UTC`)
        expect(hydrationErrors).toBe(0)
    })

    it('gives no zone when no layer is set, so the screens render as before', async () => {
        const { liveText } = await hydrate({ timeZone: undefined })
        expect(liveText).toBe('unset|UTC')
    })

    it("renders the server's zone first and the browser's once live, for a person who chose it", async () => {
        const { serverText, liveText, hydrationErrors } = await hydrate({ timeZone: SERVER_ZONE, browser: true })
        expect(serverText).toBe(`${SERVER_ZONE}|${SERVER_ZONE}`)
        // next-intl's zone follows too, so an app's own useFormatter() shows the person's zone.
        expect(liveText).toBe(`${runtimeZone}|${runtimeZone}`)
        expect(hydrationErrors).toBe(0)
    })

    it("keeps next-intl's outer zone while a browser-zone person has no layer below, so hydration agrees", async () => {
        const { serverText, liveText, hydrationErrors } = await hydrate({ timeZone: undefined, browser: true })
        expect(serverText).toBe('unset|UTC')
        expect(liveText).toBe(`${runtimeZone}|${runtimeZone}`)
        expect(hydrationErrors).toBe(0)
    })

    it('reaches a screen: a job timeline in the zone, with its short name', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const timeline = [{ status: 'queued', at: '2026-12-05T18:30:00.000Z' }] as Parameters<
            typeof JobTimeline
        >[0]['timeline']
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <DisplayTimeZoneProvider timeZone="America/Chicago">
                            <JobTimeline timeline={timeline} />
                        </DisplayTimeZoneProvider>
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        expect(container.textContent).toContain('Dec 5, 2026, 12:30 PM CST')
    })
})

/**
 * A page the server renders with its times in it, and a browser in another zone (safeinsights/sssb#1371): each process has
 * a zone of its own, which `TZ` sets, and Node reads again when it is assigned.
 */
describe('an instant on a page the server renders', () => {
    // 03:00 on the 28th in UTC, 20:00 on the 27th in Denver: another day, not only another hour.
    const AT = '2026-12-28T03:00:00.000Z'
    const before = process.env['TZ']
    afterEach(() => {
        if (before === undefined) delete process.env['TZ']
        else process.env['TZ'] = before
    })

    function Instant() {
        const show = useFormatInstant()
        return <time>{show(AT, 'dateTime')}</time>
    }
    const nothing = () => {}
    const SCREENS: Array<[string, ReactNode]> = [
        ['a component of the app', <Instant key="i" />],
        ['the job timeline', <JobTimeline key="j" timeline={[{ status: 'queued', at: AT }]} />],
        [
            'the audit list',
            <AuditListScreen
                key="a"
                rows={[
                    {
                        id: 'row-1',
                        at: AT,
                        action: 'org.updated',
                        actor: { kind: 'machine' },
                        which: null,
                        credentialKind: null,
                    },
                ]}
                query={{}}
                groups={[]}
                actors={[]}
                hasPrevious={false}
                hasNext={false}
                loading={false}
                failed={false}
                onPrevious={nothing}
                onNext={nothing}
                onQueryChange={nothing}
            />,
        ],
        [
            'the webhook deliveries',
            <WebhookDeliveriesCard
                key="w"
                deliveries={[
                    {
                        id: 'delivery-1',
                        endpointId: 'endpoint-1',
                        endpointUrl: 'https://hooks.example.test/in',
                        eventKind: 'fixture.docket-filed',
                        status: 'delivered',
                        attemptCount: 1,
                        lastError: null,
                        createdAt: AT,
                        nextAttemptAt: AT,
                        deliveredAt: AT,
                    },
                ]}
                hasMore={false}
                loading={false}
                onMore={nothing}
            />,
        ],
    ]

    async function serve(screen: ReactNode, zone: string | undefined, browser = false) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const page = (
            <NextIntlClientProvider locale="en" messages={enFramework} timeZone="UTC">
                <MantineProvider>
                    <DisplayTimeZoneProvider timeZone={zone} browser={browser}>
                        {screen}
                    </DisplayTimeZoneProvider>
                </MantineProvider>
            </NextIntlClientProvider>
        )
        // The server's zone is neither UTC nor the reader's, so a render that leaked it would show.
        process.env['TZ'] = 'Asia/Tokyo'
        const container = document.createElement('div')
        container.innerHTML = renderToString(page)
        const served = container.textContent ?? ''
        document.body.append(container)
        process.env['TZ'] = 'America/Denver'
        const mismatches: string[] = []
        let root: ReturnType<typeof hydrateRoot> | undefined
        await act(async () => {
            root = hydrateRoot(container, page, { onRecoverableError: (error) => mismatches.push(String(error)) })
        })
        unmounts.push(() => root!.unmount())
        return { served, live: container.textContent ?? '', mismatches }
    }

    it.each(SCREENS)(
        'is one text in %s on both sides with no zone set, then the time where the reader is',
        async (_, screen) => {
            const { served, live, mismatches } = await serve(screen, undefined)
            expect(served).toContain('Dec 28, 2026, 3:00 AM UTC')
            expect(mismatches).toEqual([])
            expect(live).toContain('Dec 27, 2026, 8:00 PM')
            expect(live).not.toContain('UTC')
        },
    )

    it.each(SCREENS)('is the zone set, before and after, in %s', async (_, screen) => {
        const { served, live, mismatches } = await serve(screen, 'America/Chicago')
        for (const text of [served, live]) expect(text).toContain('Dec 27, 2026, 9:00 PM CST')
        expect(mismatches).toEqual([])
    })

    it("is UTC and then the browser's zone, by name, for a person who chose it with no zone below", async () => {
        const { served, live, mismatches } = await serve(<Instant />, undefined, true)
        expect(served).toContain('Dec 28, 2026, 3:00 AM UTC')
        expect(live).toContain('Dec 27, 2026, 8:00 PM MST')
        expect(mismatches).toEqual([])
    })
})

describe('the agreements a person accepted', () => {
    async function render(timeZone: string | undefined) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const acceptances = [
            { agreementId: 'a', title: 'Terms', kind: 'terms', version: 1, acceptedAt: '2026-12-06T03:00:00.000Z' },
        ]
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <DisplayTimeZoneProvider timeZone={timeZone}>
                            <AcceptancesSection acceptances={acceptances} />
                        </DisplayTimeZoneProvider>
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        return container.textContent ?? ''
    }

    it("are dated in the display zone's day, with its name", async () => {
        expect(await render('America/Chicago')).toContain('Dec 5, 2026 CST')
    })

    it('are dated with the UTC day, as before, with no zone set', async () => {
        expect(await render(undefined)).toContain('2026-12-06')
    })
})

describe("the profile screen's time zone field", () => {
    async function render(initial: ProfileValues, onSave: (values: ProfileValues) => Promise<void> = async () => {}) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <ProfileScreen initial={initial} email="ada@example.test" locales={['en']} onSave={onSave} />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        return container
    }

    it('is not shown to an app that passes no time zone, as before', async () => {
        const container = await render({ name: 'Ada Keeper', locale: 'en' })
        expect(container.querySelector('[data-testid="profile-time-zone"]')).toBe(null)
    })

    it("shows the person's setting, and saves it with the rest", async () => {
        const saved: ProfileValues[] = []
        const container = await render({ name: 'Ada Keeper', locale: 'en', timeZone: 'browser' }, async (values) => {
            saved.push(values)
        })
        const field = container.querySelector<HTMLInputElement>('[data-testid="profile-time-zone"]')!
        expect(field.value).toBe(enFramework.timeZone.browser)
        await act(async () => {
            container.querySelector<HTMLButtonElement>('[data-testid="profile-save"]')!.click()
        })
        expect(saved).toEqual([{ name: 'Ada Keeper', locale: 'en', timeZone: 'browser' }])
    })

    it("shows a saved zone the runtime's list spells another way", async () => {
        // Some engines list `Asia/Calcutta`, others `Asia/Kolkata`: the saved one is always an option.
        const listed = vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['Asia/Calcutta'])
        try {
            const container = await render({ name: 'Ada Keeper', locale: 'en', timeZone: 'Asia/Kolkata' })
            const field = container.querySelector<HTMLInputElement>('[data-testid="profile-time-zone"]')!
            expect(field.value).toBe('Asia/Kolkata')
        } finally {
            listed.mockRestore()
        }
    })

    it('shows a saved zone this runtime does not know at all', async () => {
        const known = vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['UTC'])
        try {
            const container = await render({ name: 'Ada Keeper', locale: 'en', timeZone: 'Europe/Kyiv' })
            const field = container.querySelector<HTMLInputElement>('[data-testid="profile-time-zone"]')!
            expect(field.value).toBe('Europe/Kyiv')
        } finally {
            known.mockRestore()
        }
    })

    it("names the team's zone when the person has none of their own", async () => {
        const container = await render({ name: 'Ada Keeper', locale: 'en', timeZone: '' })
        const field = container.querySelector<HTMLInputElement>('[data-testid="profile-time-zone"]')!
        expect(field.value).toBe(enFramework.profile.timeZoneUnset)
    })
})
