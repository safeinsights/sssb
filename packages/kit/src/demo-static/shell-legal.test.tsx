import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/** The static demo hands the app's `legal` node to the sign-in and accept-invite screens it renders. */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
})

async function mountAt(hash: string, legal?: ReactNode): Promise<HTMLElement> {
    window.location.hash = hash
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    function Harness() {
        return (
            <DemoShell
                world={useDemoWorld()}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={null}
                nav={null}
                dashboard={() => null}
                extraTabs={[]}
                appName="Fixture"
                legal={legal}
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
    return container
}

// `#/dashboard` signed out is the sign-in screen.
describe.each(['#/dashboard', '#/accept-invite/none'])('the static demo at %s', (hash) => {
    it('shows the legal node the app passed', async () => {
        const container = await mountAt(hash, <span data-testid="legal" />)
        expect(container.querySelector('main [data-testid="legal"]')).not.toBeNull()
    })
})
