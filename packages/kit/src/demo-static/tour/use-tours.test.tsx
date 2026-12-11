import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import * as driver from './driver'
import { useTours, type ToursHandle } from './use-tours'

/**
 * Exit while a step's advance script runs ends the tour: the pending Next must not re-open it on the next step. And
 * one engine drives the cursor per page: a host remounted mid-tour (a provider keyed by person above `DemoShell`)
 * hands the tour to the new mount, and the old one drives nothing after it unmounts (safeinsights/sssb#516).
 */

// The real driver, its entry point watched: which script each engine hands it, and when.
vi.mock('./driver', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./driver')>()
    return { ...actual, runScript: vi.fn(actual.runScript) }
})

vi.mock('@sssb/app-config/tours', () => ({
    tours: [
        {
            id: 'probe',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['pause', 400]] },
                { textKey: 'probe.two', script: [['pause', 300]] },
            ],
        },
    ],
}))

const messages = { ...enFramework, probe: { title: 'Probe', summary: 'Probe', one: 'One', two: 'Two' } }

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.sessionStorage.clear()
    vi.mocked(driver.runScript).mockClear()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('useTours', () => {
    it('stays ended when Exit is pressed while a step advances', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours()
            return <>{handle.current.overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        const button = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

        await act(async () => {
            handle.current.tab!.onStart('probe')
        })
        expect(button('tour-exit')).not.toBeNull()
        await act(async () => {
            button('tour-next')!.click()
            await sleep(100)
        })
        await act(async () => {
            button('tour-exit')!.click()
        })
        await act(() => sleep(1_000))
        expect(button('tour-exit')).toBeNull()
        expect(handle.current.tab!.activeId).toBeNull()
    })
})

describe('useTours, remounted mid-tour', () => {
    const button = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const secondStepScript = () =>
        vi
            .mocked(driver.runScript)
            .mock.calls.filter(([script]) => script?.length === 1 && script[0]![0] === 'pause' && script[0]![1] === 300)

    it('leaves one engine driving the cursor: the new mount resumes the step, the old one drives nothing more', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const handle = {} as { current: ToursHandle }
        const remount = {} as { current: () => void }
        function Probe() {
            handle.current = useTours()
            return <>{handle.current.overlay}</>
        }
        // The host as an adopter keys it: a new key per person, so switching person remounts everything below.
        function Host() {
            const [person, setPerson] = useState(0)
            remount.current = () => setPerson((n) => n + 1)
            return <Probe key={person} />
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Host />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())

        await act(async () => {
            handle.current.tab!.onStart('probe')
        })
        // Next: the first step's advance script runs (400 ms), and the remount lands in the middle of it.
        await act(async () => {
            button('tour-next')!.click()
            await sleep(450)
        })
        await act(async () => {
            remount.current()
        })
        await act(() => sleep(1_500))

        // The new mount resumed the second step, once; the old engine's pending Next started nothing.
        expect(secondStepScript()).toHaveLength(1)
        expect(document.querySelectorAll('[data-testid="tour-exit"]')).toHaveLength(1)
        expect(handle.current.tab!.activeId).toBe('probe')
        expect(driver.isDriving()).toBe(false)
    })
})

describe('useTours, a second engine mounted beside a running one', () => {
    it('takes the page over: the first engine stops and shows no tour', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const first = {} as { current: ToursHandle }
        const second = {} as { current: ToursHandle }
        const show = {} as { current: () => void }
        function Probe({ into }: { into: { current: ToursHandle } }) {
            into.current = useTours()
            return <>{into.current.overlay}</>
        }
        function Host() {
            const [both, setBoth] = useState(false)
            show.current = () => setBoth(true)
            return (
                <>
                    <Probe into={first} />
                    {both ? <Probe into={second} /> : null}
                </>
            )
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Host />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())

        await act(async () => {
            first.current.tab!.onStart('probe')
        })
        await act(async () => {
            show.current()
        })
        await act(() => sleep(500))
        expect(first.current.tab!.activeId).toBeNull()
        expect(second.current.tab!.activeId).toBe('probe')
        expect(document.querySelectorAll('[data-testid="tour-exit"]')).toHaveLength(1)
    })
})
