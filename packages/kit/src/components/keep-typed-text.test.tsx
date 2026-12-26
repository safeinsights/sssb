import { act, lazy, type ReactNode, StrictMode, Suspense, useState } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from './theme-provider'

/** The server's HTML, typed into, then hydrated: `KeepTypedText` as every page has it, through `ThemeProvider`. */
const cleanups: (() => void)[] = []
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) act(cleanup)
    document.body.innerHTML = ''
})

const changes = vi.fn()
beforeEach(() => {
    changes.mockReset()
    // happy-dom's frames follow one another with no time between, which leaves React none to finish hydrating in.
    vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
})
afterEach(() => vi.unstubAllGlobals())

/** A controlled field, with its state shown beside it and a button that renders it again. */
function Controlled({ type = 'text', initial = '' }: { type?: string; initial?: string }) {
    const [value, setValue] = useState(initial)
    const [renders, setRenders] = useState(0)
    const onChange = (event: { currentTarget: { value: string } }) => {
        changes(event.currentTarget.value)
        setValue(event.currentTarget.value)
    }
    return (
        <>
            {type === 'textarea' ? (
                <textarea data-testid="field" value={value} onChange={onChange} />
            ) : (
                <input data-testid="field" type={type} value={value} onChange={onChange} />
            )}
            <output data-testid="state">{value}</output>
            <button data-testid="again" onClick={() => setRenders(renders + 1)} />
        </>
    )
}

const byId = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!
const field = () => byId<HTMLInputElement>('field')
const page = (children: ReactNode) => <ThemeProvider>{children}</ThemeProvider>

/** Types before hydration, then hydrates. */
async function hydrate(children: ReactNode, type: () => void) {
    const container = document.createElement('div')
    container.innerHTML = renderToString(page(children))
    document.body.append(container)
    type()
    await act(async () => {
        const root = hydrateRoot(container, page(children))
        cleanups.push(() => root.unmount())
    })
}

/** Lets the part of the page still awaited in, then gives the next telling (every 250 ms) its time. */
async function arrive(load: () => void, loaded: Promise<void>) {
    // Two acts: React finishes hydrating the part as the first one ends.
    await act(async () => {
        load()
        await loaded
    })
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 400)))
}

describe('text typed before hydration', () => {
    it.each(['text', 'email', 'password', 'search', 'textarea'])(
        'reaches the form’s state, in a %s field',
        async (type) => {
            await hydrate(<Controlled type={type} />, () => (field().value = 'typed early'))
            expect(byId('state').textContent).toBe('typed early')
            expect(changes.mock.calls).toEqual([['typed early']])
            // And stays when the field renders again, which is what used to put the server's value back.
            await act(async () => byId('again').click())
            expect(field().value).toBe('typed early')
        },
    )

    it('replaces a value the server rendered, emptied ones included', async () => {
        await hydrate(<Controlled initial="Dana" />, () => (field().value = ''))
        expect(byId('state').textContent).toBe('')
        expect(changes.mock.calls).toEqual([['']])
    })

    it('leaves the caret where the person had it', async () => {
        await hydrate(<Controlled />, () => {
            field().focus()
            field().value = 'typed early'
            field().setSelectionRange(2, 5)
        })
        expect([field().selectionStart, field().selectionEnd]).toEqual([2, 5])
    })

    it('is kept in a part of the page that hydrates later than the rest', async () => {
        let load!: () => void
        const loaded = new Promise<void>((resolve) => (load = resolve))
        const Late = lazy(async () => {
            await loaded
            return { default: Controlled }
        })
        // The server has the part already: what React hydrates it with is what comes late.
        const container = document.createElement('div')
        container.innerHTML = renderToString(
            page(
                <Suspense>
                    <Controlled />
                </Suspense>,
            ),
        )
        document.body.append(container)
        await act(async () => {
            const root = hydrateRoot(
                container,
                page(
                    <Suspense>
                        <Late />
                    </Suspense>,
                ),
            )
            cleanups.push(() => root.unmount())
        })
        field().value = 'typed late'
        expect(byId('state').textContent).toBe('')
        await arrive(load, loaded)
        expect(byId('state').textContent).toBe('typed late')
    })
})

describe('text in a part of the page that is still waiting for something beside it', () => {
    it('reaches the form once that has come, and once only', async () => {
        let load!: () => void
        const loaded = new Promise<void>((resolve) => (load = resolve))
        const Beside = lazy(async () => {
            await loaded
            return { default: () => <hr /> }
        })
        const container = document.createElement('div')
        container.innerHTML = renderToString(
            page(
                <Suspense>
                    <Controlled />
                    <hr />
                </Suspense>,
            ),
        )
        document.body.append(container)
        const heard = vi.fn()
        document.addEventListener('input', heard, { capture: true })
        cleanups.push(() => document.removeEventListener('input', heard, { capture: true }))
        field().value = 'typed early'
        // React has taken the field on by the time it stops at what is beside it, and drops any event of the part's.
        await act(async () => {
            const root = hydrateRoot(
                container,
                page(
                    <Suspense>
                        <Controlled />
                        <Beside />
                    </Suspense>,
                ),
            )
            cleanups.push(() => root.unmount())
        })
        expect(changes).not.toHaveBeenCalled()
        await arrive(load, loaded)
        expect(byId('state').textContent).toBe('typed early')
        expect(changes.mock.calls).toEqual([['typed early']])
        // Told a few times a second, not every frame.
        expect(heard.mock.calls.length).toBeLessThan(5)
    })
})

describe('a form is told once', () => {
    it.each([
        ['with a provider inside the provider', (children: ReactNode) => <ThemeProvider>{children}</ThemeProvider>],
        ['in StrictMode, which runs an effect twice', (children: ReactNode) => <StrictMode>{children}</StrictMode>],
    ])('%s', async (_, wrap) => {
        await hydrate(wrap(<Controlled initial="Dana" />), () => (field().value = 'typed early'))
        expect(changes.mock.calls).toEqual([['typed early']])
        expect(byId('state').textContent).toBe('typed early')
    })

    it('when a provider is mounted after the page has hydrated', async () => {
        function Later() {
            const [more, setMore] = useState(false)
            return (
                <>
                    <input data-testid="field" onChange={(event) => changes(event.currentTarget.value)} />
                    <button data-testid="more" onClick={() => setMore(true)} />
                    {more ? <ThemeProvider>{null}</ThemeProvider> : null}
                </>
            )
        }
        await hydrate(<Later />, () => {})
        field().value = 'abc'
        await act(async () => byId('more').click())
        expect(changes).not.toHaveBeenCalled()
    })
})

describe('what is left alone', () => {
    // A browser cleans a value to fit its field, so what it holds is not what the server sent, with nothing typed.
    // happy-dom cleans none of these: the getter stands in for the browser's, as Chromium and WebKit were measured to.
    it.each([
        ['a line ending in a textarea', 'textarea', 'a\r\nb', (raw: string) => raw.replaceAll('\r\n', '\n')],
        ['a space around an address', 'email', ' a@b.c ', (raw: string) => raw.trim()],
        ['a line break in one line', 'text', 'a\nb', (raw: string) => raw.replaceAll('\n', '')],
        ['a date that is no date', 'date', '2026-12-25T00:00:00Z', (raw: string) => (raw.includes('T') ? '' : raw)],
        ['a number that is no number', 'number', '1,5', (raw: string) => (raw.includes(',') ? '' : raw)],
    ])('%s, which the browser cleans by itself', async (_, type, initial, clean) => {
        const prototype = type === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const own = Object.getOwnPropertyDescriptor(prototype, 'value')!
        Object.defineProperty(prototype, 'value', {
            ...own,
            get(this: HTMLInputElement) {
                return clean(own.get!.call(this) as string)
            },
        })
        try {
            await hydrate(<Controlled type={type} initial={initial} />, () => {})
            expect(changes).not.toHaveBeenCalled()
            expect(byId('state').textContent).toBe(initial)
        } finally {
            Object.defineProperty(prototype, 'value', own)
        }
    })

    it('a field nobody typed in: its form hears nothing', async () => {
        await hydrate(<Controlled initial="Dana" />, () => {})
        expect(changes).not.toHaveBeenCalled()
        expect(field().value).toBe('Dana')
    })

    it('a field for several addresses, each of which the browser trims', async () => {
        const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
        Object.defineProperty(HTMLInputElement.prototype, 'value', {
            ...own,
            get(this: HTMLInputElement) {
                const raw = own.get!.call(this) as string
                return this.multiple
                    ? raw
                          .split(',')
                          .map((address) => address.trim())
                          .join(',')
                    : raw.trim()
            },
        })
        try {
            const several = 'a@b.c, d@e.f'
            await hydrate(
                <input type="email" multiple data-testid="field" value={several} onChange={changes} />,
                () => {},
            )
            expect(changes).not.toHaveBeenCalled()
        } finally {
            Object.defineProperty(HTMLInputElement.prototype, 'value', own)
        }
    })

    it('a checkbox pressed early, whose change might save at once', async () => {
        await hydrate(<input type="checkbox" data-testid="field" checked={false} onChange={changes} />, () => {
            field().checked = true
        })
        expect(changes).not.toHaveBeenCalled()
    })

    it('a page the browser rendered itself, as the static demo is', async () => {
        const container = document.createElement('div')
        document.body.append(container)
        await act(async () => {
            const root = createRoot(container)
            cleanups.push(() => root.unmount())
            root.render(page(<Controlled initial="Dana" />))
        })
        expect(changes).not.toHaveBeenCalled()
    })
})
