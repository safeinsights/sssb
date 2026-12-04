import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import type { AuthRefusal } from '../../ports/auth'
import { AccountRefused } from './account-refused'

/**
 * A person the identity provider signed in but this app refuses is told why, and signs out only by choosing to: the
 * screen never calls `onSignOut` on its own, and a sign-out that fails says so and can be tried again.
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function render(
    onSignOut: () => void | Promise<boolean | void>,
    props: { reason?: AuthRefusal['reason']; securityHref?: string } = {},
): Promise<HTMLElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <AccountRefused onSignOut={onSignOut} {...props} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return container
}

const signOutButton = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>('[data-testid="account-refused-signout"]')!

describe('AccountRefused', () => {
    it('says why, and that signing out reaches other sites sharing the sign-in, before anyone clicks', async () => {
        const onSignOut = vi.fn()
        const container = await render(onSignOut, { reason: 'other-tenant' })
        expect(container.querySelector('[data-testid="account-refused-security"]')).toBeNull()
        expect(container.textContent).toContain(enFramework.auth.refusedTitle)
        expect(container.textContent).toContain(enFramework.auth.refusedSignOutNote)
        expect(onSignOut).not.toHaveBeenCalled()
    })

    it('signs out only when the person clicks, and keeps the spinner while the page navigates', async () => {
        const onSignOut = vi.fn(async () => true)
        const container = await render(onSignOut)
        await act(async () => {
            signOutButton(container).click()
        })
        expect(onSignOut).toHaveBeenCalledTimes(1)
        expect(signOutButton(container).hasAttribute('data-loading')).toBe(true)
        expect(container.querySelector('[role="alert"]')).toBeNull()
    })

    it.each([
        ['answers false', async () => false],
        ['rejects', async () => Promise.reject(new Error('offline'))],
    ])('shows the error and lets them try again when the sign-out %s', async (_, onSignOut) => {
        const container = await render(onSignOut)
        await act(async () => {
            signOutButton(container).click()
        })
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.auth.refusedSignOutError)
        expect(signOutButton(container).hasAttribute('data-loading')).toBe(false)
    })

    it('for a session short of a required second factor, links to the security page and never says another site', async () => {
        const container = await render(vi.fn(), { reason: 'second-factor-required' })
        expect(container.textContent).toContain(enFramework.auth.securityPendingLead)
        const link = container.querySelector('[data-testid="account-refused-security"]')
        // Relative to the sign-in page, so it keeps the locale.
        expect(link?.getAttribute('href')).toBe('security')
        for (const other of ['refusedTitle', 'refusedBody', 'refusedSignOutNote'] as const) {
            expect(container.textContent).not.toContain(enFramework.auth[other])
        }
        expect(signOutButton(container)).not.toBeNull()
        const elsewhere = await render(vi.fn(), { reason: 'second-factor-required', securityHref: '/fr/security' })
        expect(elsewhere.querySelector('[data-testid="account-refused-security"]')?.getAttribute('href')).toBe(
            '/fr/security',
        )
    })

    it('given no reason, names both causes and leads to the security page, claiming neither', async () => {
        const container = await render(vi.fn())
        expect(container.textContent).toContain(enFramework.auth.refusedUnknownTitle)
        expect(container.textContent).toContain(enFramework.auth.refusedUnknownBody)
        expect(container.textContent).toContain(enFramework.auth.refusedSignOutNote)
        expect(container.textContent).not.toContain(enFramework.auth.refusedTitle)
        expect(container.textContent).not.toContain(enFramework.auth.refusedBody)
        expect(container.querySelector('[data-testid="account-refused-security"]')?.getAttribute('href')).toBe(
            'security',
        )
        expect(signOutButton(container)).not.toBeNull()
    })
})
