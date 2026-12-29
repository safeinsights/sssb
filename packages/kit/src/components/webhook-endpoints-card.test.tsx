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
    // A MultiSelect cannot be driven here: a button stands in, which adds a kind it offers and was not given.
    return {
        ...mantine,
        MultiSelect: (props: {
            onChange: (kinds: string[]) => void
            data: (string | { value: string })[]
            value: string[]
            disabled?: boolean
            'data-testid': string
        }) => {
            const offered = props.data.map((item) => (typeof item === 'string' ? item : item.value))
            const next = offered.find((kind) => !props.value.includes(kind))
            return (
                <button
                    data-testid={`stub:${props['data-testid']}`}
                    disabled={props.disabled}
                    data-offered={offered.join(' ')}
                    data-value={props.value.join(' ')}
                    onClick={() => props.onChange(next ? [...props.value, next] : [])}
                />
            )
        },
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
    await act(async () => byId('stub:webhook-event-kinds')!.click())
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

describe('an endpoint’s events on the card', () => {
    const CHANGE = 'webhook-endpoint-kinds-e1'
    const PICKER = 'stub:webhook-endpoint-kinds-picker-e1'

    async function mountEndpoint(
        eventKinds: string[],
        onChangeEventKinds?: (id: string, kinds: string[]) => Promise<void>,
    ) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        unmounts.push(() => root.unmount())
        const render = (taken: string[]) =>
            act(async () =>
                root.render(
                    <NextIntlClientProvider locale="en" messages={enFramework}>
                        <MantineProvider>
                            <WebhookEndpointsCard
                                endpoints={[
                                    {
                                        id: 'e1',
                                        url: 'https://h.example.test/a',
                                        eventKinds: taken,
                                        enabled: true,
                                        createdAt: '',
                                    },
                                ]}
                                eventKindOptions={['docket.filed']}
                                newSecret={null}
                                onCreate={async () => {}}
                                onChangeEventKinds={onChangeEventKinds}
                                onToggle={async () => {}}
                                onDelete={async () => {}}
                                onDismissSecret={() => {}}
                            />
                        </MantineProvider>
                    </NextIntlClientProvider>,
                ),
            )
        await render(eventKinds)
        const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
        const click = (id: string) => act(async () => byId(id)!.click())
        return { byId, click, render }
    }

    it('says which event it does not take, and adds it', async () => {
        const changed = vi.fn(async () => {})
        const { byId, click } = await mountEndpoint(['job.status_changed'], changed)
        expect(byId('webhook-endpoint-missing-e1')?.textContent).toBe('Not sent here: docket.filed')
        await click(CHANGE)
        // The one it takes is offered too, though the page does not offer it to a new endpoint: a save must not drop it.
        expect(byId(PICKER)?.dataset).toMatchObject({
            offered: 'docket.filed job.status_changed',
            value: 'job.status_changed',
        })
        await click(PICKER)
        await click('webhook-endpoint-kinds-save-e1')
        expect(changed).toHaveBeenCalledExactlyOnceWith('e1', ['job.status_changed', 'docket.filed'])
        expect(byId(PICKER)).toBeNull()
        expect(document.activeElement).toBe(byId(CHANGE))
    })

    it('keeps what was picked and says so when the change is refused', async () => {
        const { byId, click } = await mountEndpoint(['job.status_changed'], () => Promise.reject(new Error('refused')))
        await click(CHANGE)
        await click(PICKER)
        await click('webhook-endpoint-kinds-save-e1')
        expect(byId('webhook-endpoint-kinds-failed-e1')?.textContent).toBe(enFramework.webhooks.kindsFailed)
        expect(byId(PICKER)?.dataset['value']).toBe('job.status_changed docket.filed')
        // Pressed again, the button puts the picker away.
        await click(CHANGE)
        expect(byId(PICKER)).toBeNull()
    })

    it('keeps a kind that arrives while the picker is open, and what was picked', async () => {
        const changed = vi.fn(async () => {})
        const { byId, click, render } = await mountEndpoint(['retired.kind'], changed)
        await click(CHANGE)
        await click(PICKER)
        await render(['retired.kind', 'job.status_changed'])
        expect(byId(PICKER)?.dataset['value']).toBe('job.status_changed docket.filed')
        await click('webhook-endpoint-kinds-save-e1')
        expect(changed).toHaveBeenCalledExactlyOnceWith('e1', ['job.status_changed', 'docket.filed'])
    })

    it('holds the picker still while it saves, and leaves the focus where the person has gone', async () => {
        let done!: () => void
        const { byId, click } = await mountEndpoint(
            ['job.status_changed'],
            () => new Promise<void>((resolve) => (done = resolve)),
        )
        await click(CHANGE)
        await click(PICKER)
        await click('webhook-endpoint-kinds-save-e1')
        await click(CHANGE)
        expect((byId(PICKER) as HTMLButtonElement).disabled).toBe(true)
        byId('webhook-url')!.focus()
        await act(async () => done())
        expect(byId(PICKER)).toBeNull()
        expect(document.activeElement).toBe(byId('webhook-url'))
    })

    it('takes the focus back from the step-up’s dialog, which is closing', async () => {
        const dialog = document.createElement('div')
        dialog.setAttribute('role', 'dialog')
        dialog.append(document.createElement('button'))
        document.body.append(dialog)
        const { byId, click } = await mountEndpoint(['job.status_changed'], async () => {
            dialog.querySelector('button')!.focus()
        })
        await click(CHANGE)
        await click(PICKER)
        await click('webhook-endpoint-kinds-save-e1')
        expect(document.activeElement).toBe(byId(CHANGE))
    })

    it('names the endpoint whose controls these are', async () => {
        const { byId } = await mountEndpoint(['job.status_changed'], async () => {})
        const group = byId(CHANGE)!.closest('[role="group"]')!
        const name = document.getElementById(group.getAttribute('aria-labelledby')!)
        expect(name?.textContent).toBe('https://h.example.test/a')
    })

    it('leaves out an event the app no longer has, and saves no empty list', async () => {
        const { byId, click } = await mountEndpoint(['retired.kind', 'docket.filed'], async () => {})
        expect(byId('webhook-endpoint-missing-e1')).toBeNull()
        await click(CHANGE)
        expect(byId(PICKER)?.dataset).toMatchObject({ offered: 'docket.filed', value: 'docket.filed' })
        await click(PICKER)
        expect((byId('webhook-endpoint-kinds-save-e1') as HTMLButtonElement).disabled).toBe(true)
    })

    it('offers no change where the page wires none', async () => {
        const { byId } = await mountEndpoint(['job.status_changed'])
        expect(byId(CHANGE)).toBeNull()
        expect(byId('webhook-endpoint-missing-e1')).toBeNull()
    })
})
