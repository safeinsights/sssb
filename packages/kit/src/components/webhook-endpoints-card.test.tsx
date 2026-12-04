import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { WebhookEndpointsCard } from './webhook-endpoints-card'

/** A create the server refuses (a step-up the person did not answer, say) keeps what was typed and says so. */
vi.mock('@mantine/core', async (importOriginal) => {
    const mantine = await importOriginal<typeof import('@mantine/core')>()
    // A MultiSelect cannot be driven here: one button stands in, which chooses a kind.
    return {
        ...mantine,
        MultiSelect: ({ onChange }: { onChange: (kinds: string[]) => void }) => (
            <button data-testid="stub-kinds" onClick={() => onChange(['job.status_changed'])} />
        ),
    }
})

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
})

async function mount(onCreate: () => Promise<void>) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <WebhookEndpointsCard
                        endpoints={[]}
                        eventKindOptions={['job.status_changed']}
                        newSecret={null}
                        onCreate={onCreate}
                        onToggle={async () => {}}
                        onDelete={async () => {}}
                        onDismissSecret={() => {}}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    const url = byId('webhook-url') as HTMLInputElement
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(url, 'https://h.example.test/a')
        url.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => byId('stub-kinds')!.click())
    await act(async () => byId('webhook-create')!.click())
    return { byId, url }
}

describe('WebhookEndpointsCard', () => {
    it('keeps what was typed and says so when the create is refused', async () => {
        const { byId, url } = await mount(() => Promise.reject(new Error('refused')))
        expect(byId('webhook-create-failed')?.textContent).toBe(enFramework.webhooks.createFailed)
        expect(url.value).toBe('https://h.example.test/a')
    })

    it('clears the form when it is made', async () => {
        const { byId, url } = await mount(async () => {})
        expect(byId('webhook-create-failed')).toBeNull()
        expect(url.value).toBe('')
    })
})
