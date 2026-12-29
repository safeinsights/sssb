import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { checkWebhookTarget } from '../server-lib/webhook-dispatch'
import { DemoWebhookEndpointRefused, useDemoWorld } from './world'

/**
 * The static demo registers a webhook endpoint where the server's route does, and refuses one with the code the route
 * answers its 400 with: the same URLs through the server's own check (`checkWebhookTarget`, in simulated mode, which,
 * like the demo, resolves no name) and through the world's `createEndpoint`. Both read `@sssb/kit/core/webhook-url`.
 */
vi.mock('server-only', () => ({}))

type World = ReturnType<typeof useDemoWorld>

async function renderWorld(): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld()
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Probe />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

/** Each URL, and what the server's route answers it with: a 400's code, or null where it registers the endpoint. */
const CASES: [string, 'invalid-url' | 'no-public-address' | null][] = [
    ['not a url', 'invalid-url'],
    ['ftp://hooks.example.test/in', 'invalid-url'],
    ['javascript:alert(1)', 'invalid-url'],
    ['https://user:pass@hooks.example.test/in', 'invalid-url'],
    ['http://hooks.example.test:25/in', 'invalid-url'],
    ['http://localhost/in', 'no-public-address'],
    ['http://hooks.localhost:3000/in', 'no-public-address'],
    ['http://127.0.0.1/in', 'no-public-address'],
    ['http://0x7f.1/in', 'no-public-address'],
    ['http://10.0.0.8/in', 'no-public-address'],
    ['http://169.254.169.254/latest/meta-data', 'no-public-address'],
    ['http://[::1]/in', 'no-public-address'],
    ['http://[::ffff:10.0.0.1]/in', 'no-public-address'],
    ['http://[fd00::1]/in', 'no-public-address'],
    ['https://hooks.example.test/in', null],
    ['https://8.8.8.8/in', null],
    ['https://[2606:4700::1111]/in', null],
]

describe('a webhook endpoint URL', () => {
    it.each(CASES)("is judged by the server's check as the route answers it: %s", async (url, expected) => {
        expect(await checkWebhookTarget(url)).toBe(expected)
    })

    it('is refused by the demo with the code the server answers, and the refused endpoint is not stored', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.setActiveOrgSlug('depot'))
        for (const [url, expected] of CASES) {
            const before = world.current.endpoints.length
            let refused: unknown = null
            act(() => {
                try {
                    world.current.createEndpoint({ url, eventKinds: ['job.status_changed'] })
                } catch (error) {
                    refused = error
                }
            })
            const code = refused instanceof DemoWebhookEndpointRefused ? refused.code : refused
            expect(code, url).toBe(expected ?? null)
            expect(world.current.endpoints.length, url).toBe(expected === null ? before + 1 : before)
        }
    })

    it('has its kinds changed as the route changes them: audited by kind, refused alike, and its secret kept', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.setActiveOrgSlug('depot'))
        act(() =>
            world.current.createEndpoint({
                url: 'https://hooks.example.test/in',
                eventKinds: ['job.status_changed'],
            }),
        )
        const { id, secret } = world.current.endpoints[0]!
        const change = (eventKinds: string[]) => act(() => world.current.changeEndpointKinds(id, eventKinds))
        const recorded = () =>
            world.current.auditEntries
                .filter((entry) => entry.action === 'webhook-endpoint.kinds-changed')
                .map((entry) => entry.detail)

        change(['docket.filed'])
        expect(world.current.endpoints[0]).toMatchObject({ id, secret, eventKinds: ['docket.filed'] })
        expect(recorded()).toEqual([{ added: ['docket.filed'], removed: ['job.status_changed'] }])
        change(['docket.filed'])
        expect(recorded()).toHaveLength(1)

        for (const eventKinds of [[], ['no.such-kind']]) {
            expect(() => world.current.changeEndpointKinds(id, eventKinds)).toThrow(
                expect.objectContaining({ code: 'invalid-event-kinds' }),
            )
        }
        expect(world.current.endpoints[0]!.eventKinds).toEqual(['docket.filed'])
    })

    it('is refused with invalid-event-kinds for no kind or one the registry does not hold, as the route answers', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.setActiveOrgSlug('depot'))
        for (const eventKinds of [[], ['no.such-kind']]) {
            expect(() => world.current.createEndpoint({ url: 'https://hooks.example.test/in', eventKinds })).toThrow(
                expect.objectContaining({ code: 'invalid-event-kinds' }),
            )
        }
        expect(world.current.endpoints).toEqual([])
    })
})
