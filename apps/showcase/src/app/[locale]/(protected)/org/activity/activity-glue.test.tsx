import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityGlue } from './activity-glue'

// The glue's reading of `GET /api/audit`: which answer lands, what a failure keeps, and when "show more" is offered.
// The screen is stood in for, so each prop it is handed can be read.

const h = vi.hoisted(() => ({ props: null as null | Record<string, unknown>, replace: vi.fn() }))
vi.mock('@sssb/kit/components/audit-list-screen', () => ({
    AuditListScreen: (props: Record<string, unknown>) => {
        h.props = props
        return null
    },
}))
vi.mock('next/navigation', () => ({
    useRouter: () => ({ replace: h.replace }),
    usePathname: () => '/en/org/activity',
}))

/** A fetch the test answers when it chooses. */
let waiting: Array<(response: Response) => void> = []
const page = (ids: string[], nextCursor: string | null) =>
    new Response(JSON.stringify({ items: ids.map((id) => ({ id })), nextCursor, groups: [], actors: [] }))
const answer = async (response: Response) => {
    await act(async () => {
        waiting.shift()!(response)
    })
}
const rows = () => (h.props!['rows'] as Array<{ id: string }>).map((row) => row.id)

const unmounts: Array<() => void> = []
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    waiting = []
    h.replace.mockReset()
    vi.stubGlobal(
        'fetch',
        () =>
            new Promise<Response>((resolve) => {
                waiting.push(resolve)
            }),
    )
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.unstubAllGlobals()
})

async function mount() {
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(<ActivityGlue query={{}} />))
    unmounts.push(() => root.unmount())
}

const applySame = () =>
    act(async () => {
        ;(h.props!['onQueryChange'] as (query: object) => void)({})
    })
const loadMore = () =>
    act(async () => {
        void (h.props!['onLoadMore'] as () => Promise<void>)()
    })

describe('ActivityGlue', () => {
    it('reads the first page, then appends the next on “show more”', async () => {
        await mount()
        expect(h.props!['loading']).toBe(true)
        await answer(page(['a', 'b'], 'next'))
        expect(rows()).toEqual(['a', 'b'])
        expect(h.props!['hasMore']).toBe(true)
        await loadMore()
        await answer(page(['c'], null))
        expect(rows()).toEqual(['a', 'b', 'c'])
        expect(h.props!['hasMore']).toBe(false)
    })

    it('reads again on the same filters, offering no “show more” while it does, so no page is skipped', async () => {
        await mount()
        await answer(page(['a'], 'next'))
        await applySame()
        expect(h.replace).not.toHaveBeenCalled()
        expect(h.props!['loading']).toBe(true)
        expect(h.props!['hasMore']).toBe(false)
        await answer(page(['z', 'a'], 'next'))
        expect(rows()).toEqual(['z', 'a'])
        expect(h.props!['hasMore']).toBe(true)
    })

    it('keeps the rows a failed re-read already showed, and says it failed', async () => {
        await mount()
        await answer(page(['a'], null))
        await applySame()
        expect(h.props!['failed']).toBe(false)
        await answer(new Response('', { status: 500 }))
        expect(rows()).toEqual(['a'])
        expect(h.props!['failed']).toBe(true)
    })

    it('drops a “show more” answer that lands after the list was read again', async () => {
        await mount()
        await answer(page(['a'], 'next'))
        await loadMore()
        await applySame()
        // The older "show more" answers first.
        await answer(page(['b'], null))
        await answer(page(['z'], null))
        expect(rows()).toEqual(['z'])
    })
})
