import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '@sssb/kit/i18n/messages/en.json'
import { mergeMessages } from '@sssb/kit/i18n/messages'
import en from '../../../../../messages/en.json'
import { ProfileGlue } from './profile-glue'

/**
 * The profile's calls go through the step-up: a request the server answers with `second-factor-step-up` asks for a code
 * in a dialog and is made again once one is taken, and a download is checked (`?check`) before the browser goes to it.
 */
const verify = vi.hoisted(() => ({ confirmed: 0 }))
vi.mock('@sssb/kit/adapters/fake/second-factor-client', () => ({
    simulatedSecondFactorClient: () => ({
        verify: async () => ({
            status: 'confirm',
            needs: ['code'],
            confirm: async () => {
                verify.confirmed += 1
                return { status: 'done', value: undefined }
            },
            cancel: () => {},
        }),
    }),
}))

const STEP_UP = { error: 'second-factor-step-up', maxAgeMinutes: 10 }
const view = (exportState: object | null) => ({
    email: 'dana@example.test',
    offers: { export: true, erase: 'immediate', holdDays: 1 },
    erase: null,
    export: exportState,
})

/** `fetch` stood in for: the person's view, then each call the first time refused with a step-up. */
function serve(exportState: object | null) {
    const calls: string[] = []
    const refused = new Set<string>()
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${url}`
        calls.push(key)
        if (url === '/api/personal-data') return Response.json(view(exportState))
        if (!refused.has(key)) {
            refused.add(key)
            return Response.json(STEP_UP, { status: 403 })
        }
        return url.endsWith('?check') ? new Response(null, { status: 204 }) : Response.json({ ok: true })
    })
    return calls
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    verify.confirmed = 0
})

const flush = () =>
    act(async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    })

async function mount() {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={mergeMessages(enFramework, en)}>
                <MantineProvider>
                    <ProfileGlue simulated locale="en" />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    await flush()
    return (testId: string) => document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

async function prove(byId: (testId: string) => HTMLElement | null) {
    const field = byId('confirm-identity-code') as HTMLInputElement
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '123456')
        field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
        byId('confirm-identity')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()
}

describe('the profile glue and the step-up', () => {
    it('asks for a code before a copy is asked for, then asks for the copy again', async () => {
        const calls = serve(null)
        const byId = await mount()
        await act(async () => byId('your-data-export-request')!.click())
        await flush()
        expect(byId('confirm-identity')).not.toBeNull()
        await prove(byId)
        expect(verify.confirmed).toBe(1)
        expect(calls.filter((call) => call === 'POST /api/personal-data/export')).toHaveLength(2)
    })

    it('checks a download with the step-up before the browser goes to it', async () => {
        const calls = serve({ requestId: 'req-1', state: 'done', expiresAt: null })
        const assign = vi.fn()
        vi.stubGlobal('location', { ...window.location, assign })
        const byId = await mount()
        await act(async () => byId('your-data-export-download')!.click())
        await flush()
        expect(assign).not.toHaveBeenCalled()
        await prove(byId)
        const url = '/api/personal-data/export/req-1/download'
        expect(calls.filter((call) => call === `GET ${url}?check`)).toHaveLength(2)
        expect(assign).toHaveBeenCalledWith(url)
    })
})
