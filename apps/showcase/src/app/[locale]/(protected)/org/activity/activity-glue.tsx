'use client'

import type { Route } from 'next'
import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuditListScreen } from '@sssb/kit/components/audit-list-screen'
import { useDisplayTimeZone } from '@sssb/kit/components/time-zone'
import {
    type AuditGroup,
    type AuditListItem,
    type AuditListQuery,
    auditListQueryString,
} from '@sssb/kit/core/audit-list'

interface Page {
    items: AuditListItem[]
    nextCursor: string | null
    groups: Array<Pick<AuditGroup, 'id' | 'owner'>>
    actors?: Array<{ id: string; label: string }>
}

/** What the list shows: the rows of the query `key` names (its zone included), and whether reading it failed. */
interface View {
    key: string | null
    rows: AuditListItem[]
    cursor: string | null
    failed: boolean
}

/** The team's activity: the query is the URL's (the page reads it), the fetching is here, the screen is SSSB's. */
export function ActivityGlue({ query }: { query: AuditListQuery }) {
    const router = useRouter()
    const pathname = usePathname()
    const zone = useDisplayTimeZone()
    const search = auditListQueryString(query)
    // What the rows on screen answer: the query and the zone its days are read in.
    const key = `${search}|${zone ?? ''}`
    // The rows on screen and what they answer; a failure belongs to the query it answered.
    const [view, setView] = useState<View>({ key: null, rows: [], cursor: null, failed: false })
    // A first page is being read: "show more" waits for it, so a page is never appended to a list being replaced.
    const [reading, setReading] = useState(false)
    const [groups, setGroups] = useState<Page['groups']>([])
    const [actors, setActors] = useState<NonNullable<Page['actors']>>([])
    // Bumped by every first-page load, so an answer for an older query is dropped, never appended to the newer one.
    const sequence = useRef(0)

    const load = useCallback(
        async (after: string | null) => {
            const first = after === null
            const mine = first ? ++sequence.current : sequence.current
            if (first) setReading(true)
            const params = new URLSearchParams(search)
            // Days are the days of the zone the screen shows times in: the display zone, else the browser's.
            params.set('tz', zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
            if (after !== null) params.set('cursor', after)
            let page: Page | null = null
            try {
                const response = await fetch(`/api/audit?${params.toString()}`)
                if (response.ok) page = (await response.json()) as Page
            } catch {
                // Offline, or the server could not be reached: said as a refusal is.
            }
            if (mine !== sequence.current) return
            if (first) setReading(false)
            if (page === null) {
                // A failed read of the query already shown keeps its rows; a failed new query shows none.
                setView((previous) =>
                    previous.key === key
                        ? { ...previous, failed: true }
                        : { key, rows: [], cursor: null, failed: true },
                )
                return
            }
            const { items, nextCursor } = page
            setGroups(page.groups)
            if (page.actors) setActors(page.actors)
            setView((previous) => ({
                key,
                rows: first ? items : [...previous.rows, ...items],
                cursor: nextCursor,
                failed: false,
            }))
        },
        [key, search, zone],
    )

    useEffect(() => {
        // `load` sets state only once the response lands: syncing with an external system, as the dashboard's refreshers.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load(null)
    }, [load])

    const current = view.key === key
    return (
        <AuditListScreen
            rows={current ? view.rows : []}
            query={query}
            groups={groups}
            actors={actors}
            hasMore={current && !reading && view.cursor !== null}
            loading={!current || reading}
            failed={current && !reading && view.failed}
            onLoadMore={() => load(view.cursor)}
            onQueryChange={(next) => {
                const string = auditListQueryString(next)
                // The same filters again: the URL does not change, so read it again here (a failed page can be retried).
                if (string === search) return void load(null)
                router.replace((string ? `${pathname}?${string}` : pathname) as Route)
            }}
        />
    )
}
