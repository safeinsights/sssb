import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import type { PersonalDataSelfView } from '../../core/personal-data-view'
import { YourDataSection } from './your-data-section'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const base: PersonalDataSelfView = {
    email: 'Ada.Keeper@example.test',
    offers: { export: true, erase: 'immediate', holdDays: 14 },
    erase: null,
    export: null,
}

async function mount(view: PersonalDataSelfView, handlers: Partial<ComponentProps<typeof YourDataSection>> = {}) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const props = {
        onRequestExport: vi.fn(() => Promise.resolve()),
        onDownload: vi.fn(),
        onRequestErase: vi.fn<(email: string) => Promise<void>>(() => Promise.resolve()),
        onCancelErase: vi.fn(() => Promise.resolve()),
        ...handlers,
    }
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <YourDataSection view={view} {...props} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const get = <T extends HTMLElement = HTMLElement>(id: string) => container.querySelector<T>(`[data-testid="${id}"]`)
    return {
        container,
        props,
        get,
        async click(id: string) {
            await act(async () => {
                get(id)!.click()
            })
        },
        async type(value: string) {
            const input = get<HTMLInputElement>('your-data-erase-confirm-input')!
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
                input.dispatchEvent(new Event('input', { bubbles: true }))
            })
        },
    }
}

const exportOf = (state: NonNullable<PersonalDataSelfView['export']>['state'], more = {}) => ({
    export: { requestId: 'x', state, expiresAt: '2026-12-15T09:00:00Z', tooLarge: false, ...more },
})

describe('YourDataSection', () => {
    it("shows the section's error when a download is refused, rather than doing nothing", async () => {
        const screen = await mount(
            { ...base, ...exportOf('done') },
            { onDownload: vi.fn(() => Promise.reject(new Error('refused'))) },
        )
        await screen.click('your-data-export-download')
        expect(screen.get('personal-data-error')).not.toBeNull()
    })

    it('renders nothing when neither part is offered', async () => {
        const screen = await mount({ ...base, offers: { export: false, erase: 'none', holdDays: 14 } })
        expect(screen.get('your-data')).toBeNull()
        expect(screen.container.querySelector('h2, h3, button, input')).toBeNull()
    })

    it('shows only the part that is offered', async () => {
        const onlyExport = await mount({ ...base, offers: { export: true, erase: 'none', holdDays: 14 } })
        expect(onlyExport.get('your-data-export-request')).not.toBeNull()
        expect(onlyExport.get('your-data-erase-open')).toBeNull()
        const onlyErase = await mount({ ...base, offers: { export: false, erase: 'request', holdDays: 14 } })
        expect(onlyErase.get('your-data-export-request')).toBeNull()
        expect(onlyErase.get('your-data-erase-open')).not.toBeNull()
    })

    it.each(['none', 'expired', 'cancelled'] as const)('offers a new copy when the last one is %s', async (state) => {
        const screen = await mount(state === 'none' ? base : { ...base, ...exportOf(state) })
        await screen.click('your-data-export-request')
        expect(screen.props.onRequestExport).toHaveBeenCalledTimes(1)
    })

    it.each(['requested', 'running'] as const)('says the copy is being prepared when it is %s', async (state) => {
        const screen = await mount({ ...base, ...exportOf(state) })
        const status = screen.get('your-data-export-status')!
        expect(status.dataset['state']).toBe(state)
        expect(status.textContent).toBe(enFramework.yourData.exportPreparing)
        expect(screen.get('your-data-export-request')).toBeNull()
    })

    it('says until when a ready copy can be downloaded, and downloads it', async () => {
        const screen = await mount({ ...base, ...exportOf('done') })
        expect(screen.get('your-data-export-status')!.textContent).toBe('Your copy is ready until Dec 15, 2026')
        await screen.click('your-data-export-download')
        expect(screen.props.onDownload).toHaveBeenCalledTimes(1)
    })

    it('says a blocked copy could not be made, says when it is too large, and offers another', async () => {
        const plain = await mount({ ...base, ...exportOf('blocked') })
        expect(plain.get('your-data-export-status')!.textContent).toContain(enFramework.yourData.exportBlocked)
        expect(plain.get('your-data-export-status')!.textContent).not.toContain(enFramework.yourData.exportTooLarge)
        expect(plain.get('your-data-export-request')).not.toBeNull()
        const large = await mount({ ...base, ...exportOf('blocked', { tooLarge: true }) })
        expect(large.get('your-data-export-status')!.textContent).toContain(enFramework.yourData.exportTooLarge)
    })

    it.each(['none', 'expired', 'blocked'] as const)(
        'hides "Request a copy" and says why while an erasure is open (last copy %s)',
        async (state) => {
            const erase = { requestId: 'e', state: 'held', holdUntil: '2026-12-15T09:00:00Z', canCancel: true } as const
            const screen = await mount({ ...base, ...(state === 'none' ? {} : exportOf(state)), erase })
            expect(screen.get('your-data-export-request')).toBeNull()
            expect(screen.get('your-data-export-erasing')!.textContent).toBe(enFramework.yourData.exportErasing)
        },
    )

    it('keeps the erase button disabled until the typed text is the address, ignoring case and spaces', async () => {
        const screen = await mount(base)
        await screen.click('your-data-erase-open')
        const submit = () => screen.get<HTMLButtonElement>('your-data-erase-submit')!
        expect(submit().disabled).toBe(true)
        await screen.type('ada.keeper@example')
        expect(submit().disabled).toBe(true)
        await screen.type('  ada.KEEPER@example.test ')
        expect(submit().disabled).toBe(false)
        await screen.click('your-data-erase-submit')
        expect(screen.props.onRequestErase).toHaveBeenCalledWith('  ada.KEEPER@example.test ')
    })

    it('closes the confirm box and drops the typed address once the erasure is asked, so a cancelled one starts clean', async () => {
        const screen = await mount(base)
        await screen.click('your-data-erase-open')
        await screen.type('ada.keeper@example.test')
        await screen.click('your-data-erase-submit')
        expect(screen.props.onRequestErase).toHaveBeenCalledOnce()
        // The view (props) is the parent's to change; with the erasure gone again, the opener is back and nothing is typed.
        expect(screen.get('your-data-erase-confirm')).toBeNull()
        await screen.click('your-data-erase-open')
        expect(screen.get<HTMLInputElement>('your-data-erase-confirm-input')!.value).toBe('')
    })

    it('explains what happens, by what the app offers', async () => {
        const held = await mount(base)
        await held.click('your-data-erase-open')
        expect(held.get('your-data-erase-confirm')!.textContent).toContain('14 days')
        const asked = await mount({ ...base, offers: { ...base.offers, erase: 'request' } })
        await asked.click('your-data-erase-open')
        expect(asked.get('your-data-erase-confirm')!.textContent).toContain(enFramework.yourData.eraseExplainRequest)
    })

    it('says so and keeps the confirm box and the typed address when the server refuses', async () => {
        const screen = await mount(base, { onRequestErase: () => Promise.reject(new Error('403')) })
        await screen.click('your-data-erase-open')
        await screen.type('ada.keeper@example.test')
        await screen.click('your-data-erase-submit')
        expect(screen.get('personal-data-error')!.getAttribute('role')).toBe('alert')
        expect(screen.get('personal-data-error')!.textContent).toBe(enFramework.yourData.error)
        expect(screen.get<HTMLInputElement>('your-data-erase-confirm-input')!.value).toBe('ada.keeper@example.test')
    })

    it('says so when a copy is refused', async () => {
        const screen = await mount(base, { onRequestExport: () => Promise.reject(new Error('403')) })
        await screen.click('your-data-export-request')
        expect(screen.get('personal-data-error')).not.toBeNull()
        expect(screen.get('your-data-export-request')).not.toBeNull()
    })

    it.each([
        ['requested', enFramework.yourData.eraseStatusRequested],
        ['held', 'Your data will be erased on Dec 15, 2026'],
        ['paused', enFramework.yourData.eraseStatusPaused],
        ['running', enFramework.yourData.eraseStatusRunning],
        ['settling', enFramework.yourData.eraseStatusRunning],
        ['blocked', enFramework.yourData.eraseStatusBlocked],
    ] as const)('shows an erasure that is %s', async (state, text) => {
        const screen = await mount({
            ...base,
            erase: { requestId: 'e', state, holdUntil: '2026-12-15T09:00:00Z', canCancel: false },
        })
        const status = screen.get('your-data-erase-status')!
        expect(status.dataset['state']).toBe(state)
        expect(status.textContent).toBe(text)
        expect(screen.get('your-data-erase-open')).toBeNull()
        expect(screen.get('your-data-erase-cancel')).toBeNull()
    })

    it('cancels an erasure the person may cancel, and says so when the server refuses', async () => {
        const erase = { requestId: 'e', state: 'held', holdUntil: '2026-12-15T09:00:00Z', canCancel: true } as const
        const screen = await mount({ ...base, erase })
        await screen.click('your-data-erase-cancel')
        expect(screen.props.onCancelErase).toHaveBeenCalledTimes(1)
        const refused = await mount({ ...base, erase }, { onCancelErase: () => Promise.reject(new Error('409')) })
        await refused.click('your-data-erase-cancel')
        expect(refused.get('personal-data-error')).not.toBeNull()
    })
})
