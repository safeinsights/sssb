import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { AcceptInviteScreen, AcceptInviteShell, type AcceptInviteState } from './accept-invite-screen'
import { SignInScreen } from './sign-in-screen'

/** The app's `legal` node comes after the card on both screens, and a screen given none adds nothing for it. */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const TERMS = 'Terms'

/** The screen's column: what is directly in `main`'s one stack, in order. */
async function column(screen: ReactNode): Promise<Element[]> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>{screen}</MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return [...(container.querySelector('main > div')?.children ?? [])]
}

const invite = (state: AcceptInviteState, legal?: ReactNode) => (
    <AcceptInviteScreen state={state} legal={legal} onAccept={() => Promise.resolve()} onSignIn={() => {}} />
)

const screens: Array<[string, (legal?: ReactNode) => ReactNode]> = [
    ['SignInScreen', (legal) => <SignInScreen body={<p />} legal={legal} />],
    ['AcceptInviteShell', (legal) => <AcceptInviteShell title="Title" body={<p />} legal={legal} />],
    [
        'AcceptInviteScreen, a valid invitation',
        (legal) =>
            invite({ kind: 'valid', inviteId: 'i1', orgName: 'Harbor', role: 'member', email: 'a@b.test' }, legal),
    ],
    ['AcceptInviteScreen, an invalid invitation', (legal) => invite({ kind: 'invalid' }, legal)],
]

describe.each(screens)('%s, its legal slot', (_name, screen) => {
    it('renders what the app passes, after everything else', async () => {
        const without = await column(screen())
        const withLegal = await column(screen(<a href="#terms">{TERMS}</a>))
        expect(withLegal).toHaveLength(without.length + 1)
        expect(withLegal.at(-1)?.outerHTML).toBe('<a href="#terms">Terms</a>')
    })

    it('adds nothing for a component of the app that renders nothing', async () => {
        const Empty = () => null
        expect(await column(screen(<Empty />))).toHaveLength((await column(screen())).length)
    })

    it.each([undefined, null, false, ''])('adds nothing for %j', async (nothing) => {
        const without = await column(screen())
        const passed = await column(screen(nothing))
        expect(passed).toHaveLength(without.length)
        // The card is still the last thing in the column.
        expect(passed.at(-1)?.className).toContain('Card')
    })
})
