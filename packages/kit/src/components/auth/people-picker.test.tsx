import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import {
    PeoplePicker,
    pickerChallenge,
    type PickerChallenge,
    type PickerPerson,
    type PickerVerifyResult,
} from './people-picker'

/** A failed sign-in clears the picked person's spinner, so they can pick again; one that navigates keeps it. */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const people: PickerPerson[] = [{ id: 'p1', name: 'Pat', role: 'owner', tenantName: 'Harbor' }]

async function pick(onPick: () => Promise<boolean | void>, shown = people): Promise<HTMLButtonElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <PeoplePicker people={shown} onPick={onPick} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const button = container.querySelector<HTMLButtonElement>('[data-testid="person-p1"]')!
    await act(async () => {
        button.click()
    })
    return button
}

const loading = (button: HTMLButtonElement) => button.hasAttribute('data-loading')

describe('PeoplePicker', () => {
    it.each([
        [1, '+1 more team'],
        [2, '+2 more teams'],
    ])('says a person of %i more teams has them', async (moreTeams, said) => {
        const button = await pick(async () => {}, [{ ...people[0]!, moreTeams }])
        expect(button.textContent).toContain(said)
    })

    it.each([0, -1])('says nothing of other teams where %i are left', async (moreTeams) => {
        const button = await pick(async () => {}, [{ ...people[0]!, moreTeams }])
        expect(button.textContent).not.toContain('more team')
    })

    it('clears the spinner when the sign-in is refused', async () => {
        expect(loading(await pick(() => Promise.resolve(false)))).toBe(false)
    })

    it('clears the spinner when the sign-in request fails', async () => {
        expect(loading(await pick(() => Promise.reject(new Error('offline'))))).toBe(false)
    })

    it('keeps the spinner while a successful sign-in navigates', async () => {
        expect(loading(await pick(() => Promise.resolve(true)))).toBe(true)
    })

    it('keeps the spinner for a handler that resolves nothing, as an async handler does', async () => {
        expect(loading(await pick(async () => {}))).toBe(true)
    })

    it('takes the handlers an adopter already writes (a type-level check)', () => {
        type OnPick = Parameters<typeof PeoplePicker>[0]['onPick']
        const handlers: OnPick[] = [
            () => {},
            async (id) => {
                await Promise.resolve(id)
            },
            (id) => fetch(id).then(() => {}),
            (id) => Promise.resolve(id.length > 0),
        ]
        expect(handlers).toHaveLength(4)
    })
})

/** Renders the picker with a second step, picks Pat, and answers the container. */
async function pickWithStep(
    onPick: () => Promise<boolean | PickerChallenge>,
    onVerify?: (personId: string, kind: string, code: string) => Promise<PickerVerifyResult>,
): Promise<HTMLDivElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <PeoplePicker people={people} onPick={onPick} onVerify={onVerify} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="person-p1"]')!.click()
    })
    return container
}

async function submitCode(container: HTMLDivElement, code: string): Promise<void> {
    const input = container.querySelector<HTMLInputElement>('input[name="code"]')!
    await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(input, code)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
        container.querySelector<HTMLFormElement>('[data-testid="second-factor-step"]')!.requestSubmit()
    })
}

const challenge: PickerChallenge = { secondFactor: [{ kind: 'authenticator' }, { kind: 'backup' }] }

describe('PeoplePicker, a person with a second factor', () => {
    it('shows the second step for that person, and hands the code to onVerify', async () => {
        const verify = vi.fn(async () => true)
        const container = await pickWithStep(async () => challenge, verify)
        expect(container.querySelector('[data-testid="second-factor-step"]')).not.toBeNull()
        expect(container.querySelector('[data-testid="second-factor-choose-backup"]')).not.toBeNull()
        await submitCode(container, '123 456')
        expect(verify).toHaveBeenCalledWith('p1', 'authenticator', '123456')
    })

    it('says a refused code did not work, and stays on the step', async () => {
        const container = await pickWithStep(
            async () => challenge,
            async () => false,
        )
        await submitCode(container, '000000')
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.auth.codeError)
        expect(container.querySelector('[data-testid="second-factor-step"]')).not.toBeNull()
    })

    it('returns to the list when the person is locked out, and says so', async () => {
        const container = await pickWithStep(
            async () => challenge,
            async () => 'too-many-attempts',
        )
        await submitCode(container, '000000')
        expect(container.querySelector('[data-testid="second-factor-step"]')).toBeNull()
        expect(container.querySelector('[data-testid="picker-too-many-attempts"]')?.textContent).toBe(
            enFramework.auth.pickerTooManyAttempts,
        )
        const button = container.querySelector<HTMLButtonElement>('[data-testid="person-p1"]')!
        expect(loading(button)).toBe(false)
    })

    it('goes back to the list, its spinner cleared', async () => {
        const container = await pickWithStep(
            async () => challenge,
            async () => true,
        )
        await act(async () => {
            container.querySelector<HTMLButtonElement>('[data-testid="second-factor-back"]')!.click()
        })
        const button = container.querySelector<HTMLButtonElement>('[data-testid="person-p1"]')!
        expect(loading(button)).toBe(false)
    })

    it('treats a challenge it cannot answer as a refused sign-in: no onVerify, or no factors', async () => {
        for (const [onPick, onVerify] of [
            [async () => challenge, undefined],
            [async () => ({ secondFactor: [] }), async () => true],
        ] as const) {
            const container = await pickWithStep(onPick, onVerify)
            expect(container.querySelector('[data-testid="second-factor-step"]')).toBeNull()
            expect(loading(container.querySelector<HTMLButtonElement>('[data-testid="person-p1"]')!)).toBe(false)
        }
    })
})

describe('PeoplePicker, two picks in flight', () => {
    it('takes one pick at a time: another person cannot be picked while a sign-in is in flight', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const answers = new Map<string, (value: PickerChallenge) => void>()
        const verify = vi.fn(async () => true)
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const two = [...people, { id: 'p2', name: 'Sam', role: 'member', tenantName: 'Harbor' }]
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <PeoplePicker
                            people={two}
                            onPick={(id) => new Promise((resolve) => answers.set(id, resolve))}
                            onVerify={verify}
                        />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="person-p1"]')!.click())
        const other = container.querySelector<HTMLButtonElement>('[data-testid="person-p2"]')!
        expect(other.disabled).toBe(true)
        await act(async () => other.click())
        expect([...answers.keys()]).toEqual(['p1'])
        await act(async () => answers.get('p1')!(challenge))
        await submitCode(container, '123456')
        expect(verify).toHaveBeenCalledWith('p1', 'authenticator', '123456')
    })
})

describe('PeoplePicker, what tells two people apart', () => {
    const meta = async (teamName?: string) => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <PeoplePicker people={[{ ...people[0]!, teamName }]} onPick={() => {}} />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        return container.querySelector('[data-testid="person-p1"]')!.textContent
    }

    it('names their team where it is given, and only the role and tenant where not', async () => {
        expect(await meta('Depot')).toContain('owner · Depot · Harbor')
        expect(await meta()).toContain('owner · Harbor')
    })
})

describe('pickerChallenge', () => {
    it("reads a dev sign-in route's challenge, keeping only the factors the picker takes a code for", () => {
        expect(
            pickerChallenge({ status: 'needs-second-factor', factors: ['authenticator', 'backup', 'phone'] }),
        ).toEqual({
            secondFactor: [{ kind: 'authenticator' }, { kind: 'backup' }],
        })
    })

    it('is null for anything else', () => {
        for (const body of [
            null,
            'x',
            { status: 'refused', reason: 'invalid-code' },
            { status: 'needs-second-factor', factors: 'authenticator' },
            { status: 'needs-second-factor', factors: ['phone'] },
        ]) {
            expect(pickerChallenge(body)).toBeNull()
        }
    })
})
