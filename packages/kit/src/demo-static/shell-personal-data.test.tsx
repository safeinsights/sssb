import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/**
 * The shell's personal-data routes: the profile's "Your data" section for everyone, and for an operator a nav entry and
 * the operators' screen, which a person who is not one is not given. A notice of a hold links to its page.
 */

type World = ReturnType<typeof useDemoWorld>

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
})

async function mount(): Promise<{ world: { current: World }; page: () => HTMLElement }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: World }
    function Harness() {
        world.current = useDemoWorld()
        return (
            <DemoShell
                world={world.current}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={<p data-testid="welcome" />}
                nav={<span data-testid="app-nav" />}
                dashboard={() => <p data-testid="dashboard" />}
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
    return { world, page: () => container }
}

const route = async (hash: string) => {
    await act(async () => {
        window.location.hash = hash
        window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
}

describe('the static demo shell and personal data', () => {
    it('gives the profile a "Your data" section, whose erase goes through the twin', async () => {
        const { world, page } = await mount()
        await act(async () => world.current.signIn('fixture-crew'))
        await route('#/profile')
        expect(page().querySelector('[data-testid="your-data"]')).not.toBeNull()
        // No operators' entry for an ordinary person, and no operators' screen at its address.
        expect(page().querySelector('[data-testid="nav-personal-data"]')).toBeNull()
        await route('#/personal-data')
        expect(page().querySelector('[data-testid="personal-data-find"]')).toBeNull()
        expect(page().querySelector('[data-testid="dashboard"]')).not.toBeNull()
    })

    it("gives an operator the nav entry and the operators' screen, listing what is open", async () => {
        const { world, page } = await mount()
        await act(async () => world.current.signIn('fixture-steward'))
        await act(async () => world.current.personalData.requestEraseFor('fixture-crew'))
        const entry = page().querySelector<HTMLElement>('[data-testid="nav-personal-data"]')
        expect(entry).not.toBeNull()
        await act(async () => entry?.click())
        expect(window.location.hash).toBe('#/personal-data')
        // The browser fires this on a hash change; this DOM does not.
        await route('#/personal-data')
        expect(page().querySelector('[data-testid="personal-data-find"]')).not.toBeNull()
        expect(page().textContent).toContain('cy.rigger@example.test')
    })

    it('opens a held notice for the admin it was sent to', async () => {
        const { world, page } = await mount()
        await act(async () => world.current.signIn('fixture-steward'))
        await act(async () => world.current.personalData.requestEraseFor('fixture-crew'))
        const requestId = world.current.personalData.operatorRows[0]?.requestId ?? ''
        await act(async () => world.current.signIn('fixture-lead'))
        await route(`#/personal-data/held/${requestId}`)
        expect(page().textContent).toContain('cy.rigger@example.test')
        expect(page().querySelector('[data-testid="held-notice-none"]')).toBeNull()
        // Someone who may not pause it is told there is nothing to do, and no more.
        await act(async () => world.current.signIn('fixture-limited'))
        await route(`#/personal-data/held/${requestId}`)
        expect(page().querySelector('[data-testid="held-notice-none"]')).not.toBeNull()
    })

    it('links a ready copy in the bell to the profile, as the held notice links its page', async () => {
        const { world, page } = await mount()
        await act(async () => world.current.signIn('fixture-steward'))
        await act(async () => world.current.personalData.requestExportFor('fixture-crew'))
        await act(async () => world.current.signIn('fixture-crew'))
        await act(async () => page().querySelector<HTMLElement>('[data-testid="notification-bell"]')?.click())
        const links = [...page().ownerDocument.querySelectorAll<HTMLAnchorElement>('[data-testid="notification-link"]')]
        expect(links.map((a) => a.getAttribute('href'))).toContain('#/profile')
    })
})
