import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PersonalDataHeldNotice, PersonalDataPauseReason } from '../../core/personal-data-view'
import enFramework from '../../i18n/messages/en.json'
import { PersonalDataHeldNoticeScreen } from './held-notice-screen'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const notice: PersonalDataHeldNotice = {
    requestId: 'r1',
    email: 'cy@example.test',
    holdUntil: '2026-12-15T09:00:00Z',
}

async function mount(
    props: {
        notice?: PersonalDataHeldNotice | null
        paused?: boolean
        onPause?: (r: PersonalDataPauseReason) => Promise<void>
    } = {},
) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const onPause = vi.fn(props.onPause ?? (() => Promise.resolve()))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <PersonalDataHeldNoticeScreen
                        notice={props.notice === undefined ? notice : props.notice}
                        paused={props.paused ?? false}
                        onPause={onPause}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const get = <T extends HTMLElement = HTMLElement>(id: string) => container.querySelector<T>(`[data-testid="${id}"]`)
    return {
        container,
        onPause,
        get,
        async choose(label: string) {
            await act(async () => {
                get('held-notice-reason')!.click()
            })
            const option = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find(
                (o) => o.textContent === label,
            )!
            await act(async () => {
                option.click()
            })
        },
        async pause() {
            await act(async () => {
                get('held-notice-pause')!.click()
            })
        },
    }
}

describe('PersonalDataHeldNoticeScreen', () => {
    it('names the person and the day, and offers the pause', async () => {
        const screen = await mount()
        expect(screen.container.querySelector('h1')!.textContent).toBe('cy@example.test has asked to be erased')
        expect(screen.container.textContent).toContain('Their data will be erased on Dec 15, 2026.')
        expect(screen.get('held-notice-none')).toBeNull()
    })

    it('needs a reason, then pauses with it', async () => {
        const screen = await mount()
        expect(screen.get<HTMLButtonElement>('held-notice-pause')!.disabled).toBe(true)
        await screen.choose(enFramework.personalDataRequests.pauseReasons.handover)
        expect(screen.get<HTMLButtonElement>('held-notice-pause')!.disabled).toBe(false)
        await screen.pause()
        expect(screen.onPause).toHaveBeenCalledWith('handover')
    })

    it('says so and keeps the form when the server refuses', async () => {
        const screen = await mount({ onPause: () => Promise.reject(new Error('403')) })
        await screen.choose(enFramework.personalDataRequests.pauseReasons.dispute)
        await screen.pause()
        expect(screen.get('personal-data-error')!.getAttribute('role')).toBe('alert')
        expect(screen.get('personal-data-error')!.textContent).toBe(enFramework.heldNotice.error)
        expect(screen.get('held-notice-pause')).not.toBeNull()
    })

    it('shows a confirmation instead of the form once paused', async () => {
        const screen = await mount({ paused: true })
        expect(screen.get('held-notice-paused')!.textContent).toBe(enFramework.heldNotice.paused)
        expect(screen.get('held-notice-pause')).toBeNull()
        expect(screen.get('held-notice-reason')).toBeNull()
    })

    it('shows only the neutral text when there is no notice', async () => {
        const screen = await mount({ notice: null })
        expect(screen.get('held-notice-none')!.textContent).toBe(enFramework.heldNotice.none)
        expect(screen.container.querySelector('button, input, h1')).toBeNull()
        expect(screen.container.querySelector('main')!.textContent).toBe(enFramework.heldNotice.none)
    })
})
