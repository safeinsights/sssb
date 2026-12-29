import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { people } from '@sssb/app-config/seed'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { totpCode } from '../core/totp'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoWorldOptions } from './contracts'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/**
 * The static demo's twin of the step-up before a webhook endpoint: where a second factor is required, a stale one asks for
 * a code in the dialog before the endpoint is made. The endpoints card is stood in for by one button, since what is under
 * test is what the shell does with the card's `onCreate`.
 */
const card = vi.hoisted(() => ({ created: 0, kinds: [] as string[] }))
vi.mock('../components/webhook-endpoints-card', () => ({
    WebhookDeliveriesCard: () => null,
    WebhookEndpointsCard: ({
        endpoints,
        onCreate,
        onChangeEventKinds,
    }: {
        endpoints: { id: string; eventKinds: string[] }[]
        onCreate: (input: { url: string; eventKinds: string[] }) => Promise<void>
        onChangeEventKinds: (id: string, eventKinds: string[]) => Promise<void>
    }) => {
        card.created = endpoints.length
        card.kinds = endpoints[0]?.eventKinds ?? []
        const change = (eventKinds: string[]) => void onChangeEventKinds(endpoints[0]!.id, eventKinds).catch(() => {})
        return (
            <>
                <button
                    data-testid="stub-create"
                    onClick={() =>
                        void onCreate({ url: 'https://hooks.example.test/a', eventKinds: ['job.status_changed'] })
                    }
                />
                <button data-testid="stub-add-kind" onClick={() => change(['job.status_changed', 'docket.filed'])} />
                <button data-testid="stub-drop-kind" onClick={() => change(['docket.filed'])} />
            </>
        )
    },
}))

type World = ReturnType<typeof useDemoWorld>
const PERSON = people[0]!.id

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
    window.location.hash = ''
    vi.useRealTimers()
})

/** Mounted on a faked clock, which the demo's store keeps a hold of, so moving the time moves what both read. */
async function mount(options: DemoWorldOptions = {}) {
    vi.useFakeTimers({ toFake: ['Date'] })
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: World }
    function Harness() {
        world.current = useDemoWorld(options)
        return (
            <DemoShell
                world={world.current}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={<p data-testid="welcome" />}
                nav={<span data-testid="app-nav" />}
                dashboard={() => <p data-testid="dashboard" />}
                extraTabs={[]}
                appName="Fixture"
            />
        )
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <MantineProvider>
                    <Harness />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const byId = (testId: string) => document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    return { world, byId }
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))))
const run = async (change: () => unknown) => {
    await act(async () => void (await change()))
    await settle()
    await settle()
}

/** The person signed in on a second factor they set up, then `minutes` older. */
async function signedInThenAged(world: { current: World }, minutes: number): Promise<string> {
    await run(() => world.current.signIn(PERSON))
    let secret = ''
    await run(async () => {
        const started = await world.current.secondFactorClient.startAuthenticator()
        if (started.status !== 'done') throw new Error('could not start')
        secret = started.value.secret
        await world.current.secondFactorClient.confirmAuthenticator(totpCode(secret, Date.now()))
    })
    // The Simulator's "become this person" stands in for the sign-in with the code.
    await run(() => world.current.selectPerson(`person:${PERSON}`))
    vi.setSystemTime(Date.now() + minutes * 60_000)
    await run(() => void (window.location.hash = '#/org'))
    return secret
}

describe('the step-up before a webhook endpoint, in the static demo', () => {
    it('creates at once within the age, and where nothing is required', async () => {
        const required = await mount({ secondFactor: 'all' })
        await signedInThenAged(required.world, 9)
        await run(() => required.byId('stub-create')!.click())
        expect(required.byId('confirm-identity')).toBeNull()
        expect(card.created).toBe(1)
        expect(required.world.current.stepUpNeeded(10)).toBeNull()
    })

    it('asks for nothing where no second factor is required, however old the session', async () => {
        const off = await mount()
        await signedInThenAged(off.world, 60)
        await run(() => off.byId('stub-create')!.click())
        expect(off.byId('confirm-identity')).toBeNull()
        expect(card.created).toBe(1)
    })

    it('asks before a kind is added to an endpoint, and not before one is taken away', async () => {
        const { world, byId } = await mount({ secondFactor: 'all' })
        await signedInThenAged(world, 1)
        await run(() => byId('stub-create')!.click())
        await run(() => byId('stub-add-kind')!.click())
        expect(byId('confirm-identity')).toBeNull()
        expect(card.kinds).toEqual(['job.status_changed', 'docket.filed'])

        vi.setSystemTime(Date.now() + 20 * 60_000)
        await run(() => byId('stub-drop-kind')!.click())
        expect(byId('confirm-identity')).toBeNull()
        expect(card.kinds).toEqual(['docket.filed'])
        await run(() => byId('stub-add-kind')!.click())
        expect(byId('confirm-identity')).not.toBeNull()
        expect(card.kinds).toEqual(['docket.filed'])
    })

    it('says an invitation was not sent when the step-up is closed without a code', async () => {
        const { world, byId } = await mount({ secondFactor: 'all' })
        await signedInThenAged(world, 20)
        const email = byId('invite-email') as HTMLInputElement
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(email, 'new@example.test')
            email.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() => byId('invite-submit')!.click())
        await run(() => byId('confirm-identity-cancel')!.click())
        expect(document.body.textContent).toContain(enFramework.org.inviteFailed)
    })

    it('asks for a code once the factor is stale, and creates only once one is taken', async () => {
        const { world, byId } = await mount({ secondFactor: 'all' })
        const secret = await signedInThenAged(world, 20)
        expect(world.current.stepUpNeeded(10)).toEqual({ enrol: false })
        await run(() => byId('stub-create')!.click())
        expect(byId('confirm-identity')).not.toBeNull()
        expect(card.created).toBe(0)
        const field = byId('confirm-identity-code') as HTMLInputElement
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
                field,
                totpCode(secret, Date.now()),
            )
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() =>
            byId('confirm-identity')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        )
        expect(card.created).toBe(1)
    })
})
