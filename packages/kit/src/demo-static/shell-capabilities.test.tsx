import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'

/**
 * The static demo offers only what the app declares it uses (safeinsights/sssb#515): an app with no webhook endpoints
 * and no SMS shows no webhook cards on its team page and no SMS tab in the Simulator. Each case loads the shell
 * afresh over the declarations it names. The deliveries card lists the team on screen's alone, to its managers.
 */

/** Signs `personId` in and goes to their team page, which signing in may leave. */
async function openTeamPage(world: { current: { signIn: (personId: string) => unknown } }, personId: string) {
    await act(async () => void world.current.signIn(personId))
    await act(async () => {
        window.location.hash = '#/org'
        window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
}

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

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
    // The Simulator remembers it was open; each case opens it from closed.
    window.localStorage.clear()
    window.sessionStorage.clear()
    vi.doUnmock('../core/webhook-events')
    vi.doUnmock('../core/notifications')
})

async function teamPage(uses: { webhooks: boolean; sms: boolean }) {
    vi.resetModules()
    vi.doMock('../core/webhook-events', async (importOriginal) => ({
        ...(await importOriginal<typeof import('../core/webhook-events')>()),
        WEBHOOK_ENDPOINTS_OFFERED: uses.webhooks,
    }))
    vi.doMock('../core/notifications', async (importOriginal) => ({
        ...(await importOriginal<typeof import('../core/notifications')>()),
        NOTIFICATION_CHANNELS_IN_USE: uses.sms ? ['in_app', 'email', 'sms'] : ['in_app', 'email'],
    }))
    const { DemoShell } = await import('./shell')
    const { useDemoWorld } = await import('./world')
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: ReturnType<typeof useDemoWorld> }
    function Harness() {
        world.current = useDemoWorld()
        return (
            <DemoShell
                world={world.current}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={null}
                nav={null}
                dashboard={() => null}
                extraTabs={[]}
                appName="Fixture"
            />
        )
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <MantineProvider>
                    <Harness />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    await openTeamPage(world, 'fixture-lead')
    // Open the Simulator, whose tabs render only while it is open.
    await act(async () => document.querySelector<HTMLElement>('[data-testid="simulator-pill"]')!.click())
    return world
}

const card = () => document.querySelector('[data-testid="webhook-endpoints-card"]')
const deliveries = () => document.querySelector('[data-testid="webhook-deliveries-card"]')
const deliveryRows = () => document.querySelectorAll('[data-testid^="webhook-delivery-row-"]')
const smsTab = () => document.querySelector('[data-testid="simulator-tab-messages"]')

describe("the static demo's team page and Simulator", () => {
    it('show the webhook cards and the SMS tab to an app that uses both', async () => {
        await teamPage({ webhooks: true, sms: true })
        expect(card()).not.toBeNull()
        expect(deliveries()).not.toBeNull()
        expect(smsTab()).not.toBeNull()
    })

    it('show none of them to an app with no webhook endpoints and no SMS', async () => {
        await teamPage({ webhooks: false, sms: false })
        expect(document.querySelector('[data-testid^="simulator-tab-"]')).not.toBeNull()
        expect(card()).toBeNull()
        expect(deliveries()).toBeNull()
        expect(smsTab()).toBeNull()
    })

    it('list the deliveries of the team on screen alone, to the people who manage it', async () => {
        const world = await teamPage({ webhooks: true, sms: true })
        await act(async () =>
            world.current.createEndpoint({
                url: 'https://depot.example.test/hook',
                eventKinds: ['job.status_changed'],
            }),
        )
        await act(async () => world.current.startJob('export-dockets'))
        expect(deliveryRows().length).toBeGreaterThan(0)

        // A sibling team, then the other tenant's team of the same slug.
        await act(async () => world.current.setActiveOrgSlug('annex'))
        expect(deliveries()).not.toBeNull()
        expect(deliveryRows()).toHaveLength(0)
        await openTeamPage(world, TWIN.id)
        expect(deliveries()).not.toBeNull()
        expect(deliveryRows()).toHaveLength(0)

        // A plain member of the team whose deliveries these are.
        await openTeamPage(world, 'fixture-crew')
        expect(document.querySelector('[data-testid="invite-email"], [data-testid="org-activity-link"]')).toBeNull()
        expect(card()).toBeNull()
        expect(deliveries()).toBeNull()
    })
})
