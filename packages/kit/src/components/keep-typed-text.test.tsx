import { act, lazy, type ReactNode, Suspense, useState } from 'react'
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
beforeEach(() => changes.mockReset())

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
        await act(async () => {
            load()
            await loaded
            await new Promise((resolve) => setTimeout(resolve, 100))
        })
        expect(byId('state').textContent).toBe('typed late')
    })
})

describe('what is left alone', () => {
    it('a field nobody typed in: its form hears nothing', async () => {
        await hydrate(<Controlled initial="Dana" />, () => {})
        expect(changes).not.toHaveBeenCalled()
        expect(field().value).toBe('Dana')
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
