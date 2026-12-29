import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import {
    useWebhookEndpoints,
    WebhookDeliveriesCard,
    type WebhookDeliveryItem,
    type WebhookEndpointItem,
    WebhookEndpointsCard,
} from './webhook-endpoints-card'

/** The two cards over `useWebhookEndpoints`, as a team page renders them, against a server each case scripts. */
const h = vi.hoisted(() => ({
    fetchKit: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
}))
vi.mock('./kit-fetch', () => ({ useKitFetch: () => h.fetchKit }))

const endpoint = (id: string, enabled = true): WebhookEndpointItem => ({
    id,
    url: `https://${id}.example.test/in`,
    eventKinds: ['job.status_changed'],
    enabled,
    createdAt: '2026-12-20T12:00:00.000Z',
})
const delivery = (id: string, over: Partial<WebhookDeliveryItem> = {}): WebhookDeliveryItem => ({
    id,
    endpointId: 'e1',
    endpointUrl: 'https://e1.example.test/in',
    eventKind: 'job.status_changed',
    status: 'delivered',
    attemptCount: 1,
    nextAttemptAt: '2026-12-20T12:00:00.000Z',
    lastError: null,
    createdAt: '2026-12-20T12:00:00.000Z',
    deliveredAt: '2026-12-20T12:00:01.000Z',
    ...over,
})

const json = (body: unknown, status = 200) => Response.json(body, { status })
const refused = () => json({ error: 'refused' }, 403)

/** What the server answers; a case replaces a part of it. */
let served: {
    endpoints: () => Response | Promise<Response>
    deliveries: (cursor: string | null) => Response | Promise<Response>
    change: () => Response | Promise<Response>
}

/** How many calls went through `run`, the step-up. */
let ran = 0
/** What happens while the step-up's dialog is open, after which `run` makes its call once more; null for no dialog. */
let stepUp: (() => void) | null = null

const unmounts: Array<() => void> = []
beforeEach(() => {
    ran = 0
    stepUp = null
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    served = {
        endpoints: () => json({ endpoints: [endpoint('e1')] }),
        deliveries: () => json({ deliveries: [], nextCursor: null }),
        change: () => json({ ok: true }),
    }
    h.fetchKit.mockReset().mockImplementation(async (path, init) => {
        if (init?.method) return served.change()
        const url = new URL(path, 'http://localhost')
        if (url.pathname === '/api/webhook-endpoints') return served.endpoints()
        return served.deliveries(url.searchParams.get('cursor'))
    })
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
})

/** The hook as the last render answered it: what a page would spread onto the cards. */
const page: { current: ReturnType<typeof useWebhookEndpoints> | null } = { current: null }
function Cards({ enabled, onRender }: { enabled: boolean; onRender: (hook: typeof page.current) => void }) {
    const webhooks = useWebhookEndpoints({
        run: async (call) => {
            ran += 1
            const answer = await call()
            if (!stepUp) return answer
            stepUp()
            return call()
        },
        enabled,
    })
    onRender(webhooks)
    return (
        <>
            <WebhookEndpointsCard {...webhooks.endpointsCard} eventKindOptions={['job.status_changed']} />
            <WebhookDeliveriesCard {...webhooks.deliveriesCard} />
        </>
    )
}

async function mount(enabled = true) {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    unmounts.push(() => root.unmount())
    await act(async () =>
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <Cards enabled={enabled} onRender={(hook) => (page.current = hook)} />
                </MantineProvider>
            </NextIntlClientProvider>,
        ),
    )
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (id: string) => act(async () => byId(id)!.click())
/** The deliveries on screen, in order. */
const rows = () =>
    [...document.querySelectorAll('[data-testid^="webhook-delivery-row-"]')].map((row) =>
        row.getAttribute('data-testid')!.replace('webhook-delivery-row-', ''),
    )
const changes = () =>
    h.fetchKit.mock.calls.filter(([, init]) => init?.method).map(([path, init]) => [init!.method, path, init!.body])

/** An answer the case gives when it chooses. */
function later() {
    let answer!: (response: Response) => void
    const response = new Promise<Response>((resolve) => (answer = resolve))
    return { response, answer }
}

describe('the endpoints card over useWebhookEndpoints', () => {
    it('reads nothing for a person who may not manage the team', async () => {
        await mount(false)
        expect(h.fetchKit).not.toHaveBeenCalled()
        expect(byId('webhook-endpoints-empty')).not.toBeNull()
    })

    it('turns an endpoint off, and shows the lists as they are after it', async () => {
        await mount()
        served.endpoints = () => json({ endpoints: [endpoint('e1', false)] })
        await click('webhook-endpoint-toggle-e1')
        expect(changes()).toEqual([['PATCH', '/api/webhook-endpoints/e1', '{"enabled":false}']])
        expect((byId('webhook-endpoint-toggle-e1') as HTMLInputElement).checked).toBe(false)
    })

    describe("changing an endpoint's events", () => {
        const takes = (...eventKinds: string[]) => json({ endpoints: [{ ...endpoint('e1'), eventKinds }] })
        const change = (...kinds: string[]) => page.current!.endpointsCard.onChangeEventKinds('e1', kinds)
        const sent = () => changes().map(([, , body]) => JSON.parse(body as string).eventKinds as string[])

        it("goes through the step-up's run, and rejects a refused change", async () => {
            await mount()
            await act(() => change('docket.filed'))
            expect(changes()).toEqual([['PATCH', '/api/webhook-endpoints/e1', '{"eventKinds":["docket.filed"]}']])
            expect(ran).toBe(1)
            served.change = refused
            await expect(change('job.status_changed')).rejects.toThrow('answered 403')
        })

        it('keeps a kind somebody else added since the page was read, and does not put back one they took away', async () => {
            served.endpoints = () => takes('job.status_changed')
            await mount()
            served.endpoints = () => takes('docket.filed')
            // On screen it takes one kind; the person adds nothing but asks for both.
            await act(() => change('job.status_changed', 'docket.filed'))
            expect(sent()).toEqual([['docket.filed']])
        })

        it('shows the change though the list cannot be read again, so the next one does not undo it', async () => {
            await mount()
            let reads = 0
            served.endpoints = () => (++reads === 1 ? takes('job.status_changed') : refused())
            await act(() => change('job.status_changed', 'docket.filed'))
            expect(sent()).toEqual([['job.status_changed', 'docket.filed']])
            expect(page.current!.endpointsCard.endpoints[0]!.eventKinds).toEqual(['job.status_changed', 'docket.filed'])
        })

        it('makes the change to what the endpoint takes once the step-up is over, not before it', async () => {
            served.endpoints = () => takes('job.status_changed')
            await mount()
            served.endpoints = () => takes()
            stepUp = () => (served.endpoints = () => takes('job.status_changed'))
            await act(() => change('job.status_changed', 'docket.filed'))
            expect(sent()).toEqual([['docket.filed'], ['job.status_changed', 'docket.filed']])
        })

        it('shows what the endpoint takes now when the change is refused', async () => {
            served.endpoints = () => takes('job.status_changed', 'docket.filed')
            await mount()
            served.endpoints = () => takes('docket.filed')
            served.change = refused
            await act(() => expect(change('job.status_changed')).rejects.toThrow('answered 403'))
            expect(page.current!.endpointsCard.endpoints[0]!.eventKinds).toEqual(['docket.filed'])
        })

        it('changes nothing when the list cannot be read first', async () => {
            await mount()
            served.endpoints = refused
            await expect(change('docket.filed')).rejects.toThrow('answered 403')
            expect(changes()).toEqual([])
        })
    })

    it('removes an endpoint', async () => {
        await mount()
        served.endpoints = () => json({ endpoints: [] })
        await click('webhook-endpoint-delete-e1')
        expect(changes()).toEqual([['DELETE', '/api/webhook-endpoints/e1', undefined]])
        expect(byId('webhook-endpoint-e1')).toBeNull()
    })

    it.each([
        ['refused', refused],
        ['unable to connect', () => Promise.reject(new TypeError('fetch failed'))],
    ])('leaves the list as it was, and its controls usable, when a change is %s', async (_, change) => {
        await mount()
        served.change = change
        const reads = h.fetchKit.mock.calls.length
        await click('webhook-endpoint-toggle-e1')
        await click('webhook-endpoint-delete-e1')
        expect(changes()).toHaveLength(2)
        // Nothing changed, so nothing is read again.
        expect(h.fetchKit.mock.calls).toHaveLength(reads + 2)
        const toggle = byId('webhook-endpoint-toggle-e1') as HTMLInputElement
        expect([toggle.checked, toggle.disabled]).toEqual([true, false])
    })

    it('shows a new endpoint’s secret until it is dismissed, and rejects a refused one', async () => {
        await mount()
        const input = { url: 'https://new.example.test/in', eventKinds: ['job.status_changed'] }
        served.change = () => json({ id: 'e2', secret: 'whsec_once' })
        await act(() => page.current!.endpointsCard.onCreate(input))
        expect(changes()).toEqual([['POST', '/api/webhook-endpoints', JSON.stringify(input)]])
        expect(byId('webhook-new-secret-value')?.textContent).toBe('whsec_once')
        await click('webhook-secret-dismiss')
        expect(byId('webhook-new-secret')).toBeNull()

        served.change = refused
        await expect(page.current!.endpointsCard.onCreate(input)).rejects.toThrow('answered 403')
        expect(byId('webhook-new-secret')).toBeNull()
    })

    it('keeps the newer list when an older read answers last', async () => {
        const slow = later()
        served.endpoints = () => slow.response
        await mount()
        served.endpoints = () => json({ endpoints: [endpoint('newer')] })
        await act(() => page.current!.endpointsCard.onToggle('newer', true))
        await act(async () => slow.answer(json({ endpoints: [endpoint('older')] })))
        expect(byId('webhook-endpoint-newer')).not.toBeNull()
        expect(byId('webhook-endpoint-older')).toBeNull()
    })
})

describe('the deliveries card over useWebhookEndpoints', () => {
    it('shows each delivery’s status, and the error of one that failed', async () => {
        const error = 'refused: no public address'
        served.deliveries = () =>
            json({
                deliveries: [delivery('d2', { status: 'dead', lastError: error }), delivery('d1')],
                nextCursor: null,
            })
        await mount()
        expect(rows()).toEqual(['d2', 'd1'])
        expect(byId('webhook-delivery-status-d2')?.textContent).toBe(enFramework.webhooks.deliveryStatus.dead)
        expect(byId('webhook-delivery-error-d2')?.textContent).toContain(error)
        expect(byId('webhook-delivery-error-d1')).toBeNull()
        expect(byId('webhook-deliveries-more')).toBeNull()
    })

    it('adds the older page below, by its cursor, then offers no more', async () => {
        served.deliveries = (cursor) =>
            cursor === null
                ? json({ deliveries: [delivery('d2')], nextCursor: 'after d2&' })
                : json({ deliveries: [delivery('d1')], nextCursor: null })
        await mount()
        await click('webhook-deliveries-more')
        expect(h.fetchKit).toHaveBeenLastCalledWith('/api/webhook-deliveries?cursor=after%20d2%26')
        expect(rows()).toEqual(['d2', 'd1'])
        expect(byId('webhook-deliveries-more')).toBeNull()
    })

    it('drops an older page that answers after a refresh, and asks for none while refreshing', async () => {
        const older = later()
        served.deliveries = (cursor) =>
            cursor === null ? json({ deliveries: [delivery('d2')], nextCursor: 'c1' }) : older.response
        await mount()
        await click('webhook-deliveries-more')

        const refresh = later()
        served.deliveries = () => refresh.response
        await act(async () => page.current!.deliveriesCard.onRefresh())
        const reads = h.fetchKit.mock.calls.length
        await act(async () => page.current!.deliveriesCard.onMore())
        expect(h.fetchKit.mock.calls).toHaveLength(reads)

        await act(async () => older.answer(json({ deliveries: [delivery('d1')], nextCursor: null })))
        expect(rows()).toEqual(['d2'])
        await act(async () => refresh.answer(json({ deliveries: [delivery('d3')], nextCursor: null })))
        expect(rows()).toEqual(['d3'])
        expect(page.current!.deliveriesCard.loading).toBe(false)
    })

    it('keeps the list, and stops loading, when a refresh fails', async () => {
        served.deliveries = () => json({ deliveries: [delivery('d1')], nextCursor: null })
        await mount()
        served.deliveries = refused
        await click('webhook-deliveries-refresh')
        expect(rows()).toEqual(['d1'])
        expect(page.current!.deliveriesCard.loading).toBe(false)
    })
})
