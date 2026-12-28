import { MantineProvider, type MantineThemeOverride } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { UserMenu } from './user-menu'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function trigger(
    user: { name: string; email: string },
    props: { onSecurity?: () => void; onProfile?: () => void } = {},
    theme?: MantineThemeOverride,
): Promise<HTMLElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider {...(theme ? { theme } : {})}>
                    <UserMenu user={user} onSignOut={() => {}} {...props} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return container.querySelector<HTMLElement>('[data-testid="user-menu"]')!
}

/** The trigger's avatar shows the letters `avatarInitials` derives, not Mantine's first character of each word. */
describe('UserMenu avatar', () => {
    it('shows the first and last letter-words, not a punctuation character', async () => {
        const button = await trigger({ name: 'Ana (Bea) Cruz', email: 'ana@example.test' })
        const avatar = button.querySelector('[aria-hidden="true"]')!
        expect(avatar.textContent).toBe('AC')
    })

    it('falls back to the email when the name has no letters', async () => {
        const button = await trigger({ name: '(  )', email: 'dana@example.test' })
        expect(button.querySelector('[aria-hidden="true"]')!.textContent).toBe('D')
    })
})

/** The initials' fill: the trigger's, and the one in the menu's header (safeinsights/sssb#1247). */
describe("UserMenu's initials", () => {
    const user = { name: 'Ada Keeper', email: 'ada@example.test' }
    const fills = async (theme?: MantineThemeOverride) => {
        const button = await trigger(user, {}, theme)
        await act(async () => button.click())
        return [...document.querySelectorAll<HTMLElement>('.mantine-Avatar-placeholder')].map((avatar) => [
            avatar.style.background,
            avatar.style.color,
        ])
    }

    it('are white on the near-black neutral where the theme names no fill', async () => {
        const plain = ['var(--mantine-color-dark-6)', '#fff']
        expect(await fills()).toEqual([plain, plain])
    })

    it("are white on the theme's sssbAvatar fill, one of its colours or any CSS colour", async () => {
        const grape = ['var(--mantine-color-grape-9)', '#fff']
        expect(await fills({ other: { sssbAvatar: 'grape.9' } })).toEqual([grape, grape])
        for (const unmount of unmounts.splice(0)) act(unmount)
        document.body.replaceChildren()
        const own = ['#0b3d91', '#fff']
        expect(await fills({ other: { sssbAvatar: '#0b3d91' } })).toEqual([own, own])
    })
})

/** The security entry is offered only to an app that mounts a security screen, between Profile and Sign out. */
describe('UserMenu security entry', () => {
    const user = { name: 'Ada Keeper', email: 'ada@example.test' }
    const items = () =>
        [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.getAttribute('data-testid'))

    it('is not offered without onSecurity', async () => {
        const button = await trigger(user, { onProfile: () => {} })
        await act(async () => button.click())
        expect(items()).toEqual(['menu-profile', 'menu-signout'])
    })

    it('sits between Profile and Sign out, and calls onSecurity', async () => {
        const onSecurity = vi.fn()
        const button = await trigger(user, { onProfile: () => {}, onSecurity })
        await act(async () => button.click())
        expect(items()).toEqual(['menu-profile', 'menu-security', 'menu-signout'])
        await act(async () => document.querySelector<HTMLElement>('[data-testid="menu-security"]')!.click())
        expect(onSecurity).toHaveBeenCalledTimes(1)
        expect(document.querySelector('[data-testid="menu-security"]')?.textContent).toBe(
            enFramework.auth.securityTitle,
        )
    })
})
