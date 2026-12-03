import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { PeopleApp, type Person } from './people-app'

// The People tab's authenticator readout: the code the host supplies, for the people who have set one up.
const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.useRealTimers()
})

const person = (id: string, authenticator: boolean): Person => ({
    key: `person:${id}`,
    name: id,
    email: `${id}@example.test`,
    role: 'member',
    tenantSlug: 'harbor',
    status: 'active',
    hasAccount: true,
    unreadMail: 0,
    authenticator,
})

async function render(authenticatorCode?: (key: string) => Promise<string | null>): Promise<HTMLDivElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <PeopleApp
                        people={[person('ada', true), person('bo', false)]}
                        viewpoint={null}
                        onSelect={() => {}}
                        authenticatorCode={authenticatorCode}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return container
}

describe('PeopleApp, the authenticator readout', () => {
    it('shows the current code of a person who has an authenticator, and asks for no one else', async () => {
        const load = vi.fn(async () => '123456')
        const container = await render(load)
        expect(container.querySelector('[data-testid="authenticator-code-ada"]')?.textContent).toBe('Code 123456')
        expect(container.querySelector('[data-testid="authenticator-code-bo"]')).toBeNull()
        expect(load).toHaveBeenCalledWith('person:ada')
        expect(load).not.toHaveBeenCalledWith('person:bo')
    })

    it('asks again while it is shown, so the code follows the authenticator', async () => {
        vi.useFakeTimers()
        let next = '111111'
        const container = await render(async () => next)
        next = '222222'
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_000)
        })
        expect(container.querySelector('[data-testid="authenticator-code-ada"]')?.textContent).toBe('Code 222222')
    })

    it('shows nothing when the host supplies no readout, answers none, or fails', async () => {
        expect((await render()).querySelector('[data-testid="authenticator-code-ada"]')).toBeNull()
        expect((await render(async () => null)).querySelector('[data-testid="authenticator-code-ada"]')).toBeNull()
        const failing = await render(() => Promise.reject(new Error('offline')))
        expect(failing.querySelector('[data-testid="authenticator-code-ada"]')).toBeNull()
    })
})
