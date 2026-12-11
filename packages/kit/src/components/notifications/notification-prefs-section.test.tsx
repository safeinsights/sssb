import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { NotificationPrefsSection } from './notification-prefs-section'

// The app delivers in the app and by email only, and its kinds are the framework's (safeinsights/sssb#515).
vi.mock('../../core/notifications', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../core/notifications')>()
    return {
        ...actual,
        NOTIFICATION_CHANNELS_IN_USE: ['in_app', 'email'],
        NOTIFICATION_KINDS_IN_USE: actual.FRAMEWORK_NOTIFICATION_KINDS,
    }
})

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function mount(node: React.ReactNode) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>{node}</MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return container
}

const toggles = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('[data-testid^="pref-"]')].map((el) => el.dataset['testid'])

describe('NotificationPrefsSection', () => {
    it('offers the channels the app delivers on, and no SMS row for an app without SMS', async () => {
        const container = await mount(<NotificationPrefsSection prefs={[]} onToggle={async () => {}} />)
        const shown = toggles(container)
        expect(shown).toContain('pref-org.invited-email')
        expect(shown.some((id) => id?.endsWith('-sms'))).toBe(false)
        expect(container.textContent).not.toContain(enFramework.notifications.channelSms)
    })

    it('offers the kinds and channels its caller passes, under its own heading, for an app that groups its kinds', async () => {
        const container = await mount(
            <NotificationPrefsSection
                prefs={[]}
                onToggle={async () => {}}
                kinds={['job.completed']}
                channels={['email']}
                title="Reports"
                hint="When a report is ready."
            />,
        )
        expect(toggles(container)).toEqual(['pref-job.completed-email'])
        expect(container.querySelector('h2')?.textContent).toBe('Reports')
        expect(container.textContent).toContain('When a report is ready.')
    })

    // Nobody may turn the operators' stuck-erasure alarm off, so no switch is shown for it, even where the caller's own
    // list names it (or the default list does, as this file's mock of the kinds in use does).
    it('never offers a switch for the stuck-erasure alarm', async () => {
        const fromDefault = await mount(<NotificationPrefsSection prefs={[]} onToggle={async () => {}} />)
        expect(toggles(fromDefault).some((id) => id?.startsWith('pref-personal-data.erasure-stuck'))).toBe(false)
        const fromCaller = await mount(
            <NotificationPrefsSection
                prefs={[]}
                onToggle={async () => {}}
                kinds={['personal-data.erasure-stuck', 'org.invited']}
                channels={['email']}
            />,
        )
        expect(toggles(fromCaller)).toEqual(['pref-org.invited-email'])
    })

    it('leaves out a channel its caller passes that the app does not deliver on', async () => {
        const container = await mount(
            <NotificationPrefsSection
                prefs={[]}
                onToggle={async () => {}}
                kinds={['org.invited']}
                channels={['sms', 'email']}
            />,
        )
        expect(toggles(container)).toEqual(['pref-org.invited-email'])
    })
})
