import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditListItem, AuditListQuery } from '../core/audit-list'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages, type MessageTree } from '../i18n/messages'
import { AuditListScreen } from './audit-list-screen'

// The audit list's screen (safeinsights/sssb#473): what it says for each row, what the filters hand back, and what it
// never shows. The server's page is `server-lib/audit-list-page.test.ts`'s to prove.

const APP: MessageTree = {
    auditActions: { docket: { created: 'filed a docket' } },
    auditGroups: { dockets: 'Dockets' },
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
})

const row = (overrides: Partial<AuditListItem>): AuditListItem => ({
    id: 'row-1',
    at: '2026-12-05T18:30:00.000000Z',
    action: 'docket.created',
    which: null,
    actor: { kind: 'person', label: 'Ada Keeper' },
    ...overrides,
})

async function mount(props: Partial<Parameters<typeof AuditListScreen>[0]> = {}) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const onQueryChange = vi.fn<(query: AuditListQuery) => void>()
    const onLoadMore = vi.fn(async () => {})
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={mergeMessages(enFramework as MessageTree, APP)}>
                <MantineProvider>
                    <AuditListScreen
                        rows={[]}
                        query={{}}
                        groups={[
                            { id: 'dockets', owner: 'app' },
                            { id: 'jobs', owner: 'framework' },
                        ]}
                        actors={[{ id: 'fixture-lead', label: 'Ada Keeper' }]}
                        hasMore={false}
                        onLoadMore={onLoadMore}
                        onQueryChange={onQueryChange}
                        {...props}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const all = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
    const one = (id: string) => all(id)[0]
    const text = () => container.textContent ?? ''
    return { container, one, all, text, onQueryChange, onLoadMore }
}

/** React's controlled inputs ignore a plain value write: set it through the element's own setter. */
async function type(element: HTMLElement, value: string) {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!
    await act(async () => {
        setter.call(element, value)
        element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    })
}

const submit = async (form: HTMLElement) => {
    await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
}

describe('AuditListScreen', () => {
    it('says who did what, which, and the app’s line and link', async () => {
        const { text, one, all } = await mount({
            rows: [
                row({ id: 'a', detail: 'Mooring fees', href: '/dockets/1' }),
                row({
                    id: 'b',
                    action: 'schedule.fired',
                    which: 'digest-email',
                    actor: { kind: 'system', name: 'scheduler' },
                }),
                row({ id: 'c', actor: { kind: 'erased' }, detail: 'only a line' }),
                row({ id: 'd', actor: { kind: 'machine' } }),
                row({ id: 'e', actor: { kind: 'person', label: null } }),
            ],
        })
        expect(all('audit-list-row')).toHaveLength(5)
        expect(text()).toContain('Ada Keeper: filed a docket')
        expect(text()).toContain('(digest-email)')
        expect(text()).toContain('An erased person: filed a docket')
        expect(text()).toContain('A service credential: filed a docket')
        expect(text()).toContain('Someone: filed a docket')
        expect(one('audit-list-link')?.getAttribute('href')).toBe('/dockets/1')
        expect(one('audit-list-link')?.textContent).toBe('Mooring fees')
        expect(one('audit-list-detail')?.textContent).toBe('only a line')
    })

    it('shows the filters, with SSSB’s and the app’s group labels', async () => {
        const { one } = await mount()
        const options = [...one('audit-list-group')!.querySelectorAll('option')].map((o) => o.textContent)
        expect(options).toEqual(['All activity', 'Dockets', 'Jobs and schedules'])
        expect(one('audit-list-actor')).toBeDefined()
        expect(one('audit-list-clear')).toBeUndefined()
    })

    it('hands back what was chosen when the form is submitted, and nothing empty', async () => {
        const { one, onQueryChange } = await mount()
        await type(one('audit-list-group')!, 'jobs')
        await type(one('audit-list-actor')!, 'fixture-lead')
        await type(one('audit-list-from')!, '2026-12-01')
        await type(one('audit-list-search')!, '  moor  ')
        expect(onQueryChange).not.toHaveBeenCalled()
        await submit(one('audit-list-filters')!)
        expect(onQueryChange).toHaveBeenCalledWith({
            group: 'jobs',
            actor: 'fixture-lead',
            from: '2026-12-01',
            q: 'moor',
        })
    })

    it('starts from the query, offers to clear it, and keeps a chosen person who is not offered', async () => {
        const { one, onQueryChange } = await mount({ query: { actor: 'left-the-team', q: 'moor' }, actors: [] })
        const select = one('audit-list-actor') as HTMLSelectElement
        expect(select.value).toBe('left-the-team')
        expect(select.textContent).toContain('Selected person')
        expect((one('audit-list-search') as HTMLInputElement).value).toBe('moor')
        await act(async () => {
            one('audit-list-clear')!.click()
        })
        expect(onQueryChange).toHaveBeenCalledWith({})
    })

    it('hides the actor filter when nobody is offered', async () => {
        const { one } = await mount({ actors: [] })
        expect(one('audit-list-actor')).toBeUndefined()
    })

    it('says it is empty, or that nothing matches, and says a refusal', async () => {
        expect((await mount()).text()).toContain('No activity yet.')
        expect((await mount({ query: { q: 'zz' } })).text()).toContain('Nothing matches these filters.')
        const refused = await mount({ failed: true, query: { q: 'zz' } })
        expect(refused.one('audit-list-error')?.getAttribute('role')).toBe('alert')
        expect(refused.one('audit-list-empty')).toBeUndefined()
        expect((await mount({ loading: true })).one('audit-list-loading')?.getAttribute('role')).toBe('status')
    })

    it('offers more only when there is more, and asks for it', async () => {
        expect((await mount()).one('audit-list-load-more')).toBeUndefined()
        const { one, onLoadMore } = await mount({ hasMore: true, rows: [row({})] })
        await act(async () => {
            one('audit-list-load-more')!.click()
        })
        expect(onLoadMore).toHaveBeenCalledTimes(1)
    })
})
