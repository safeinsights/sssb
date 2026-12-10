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

/** The team's activity: the query is the URL's (the page reads it), the fetching is here, the screen is SSSB's. */
export function ActivityGlue({ query }: { query: AuditListQuery }) {
    const router = useRouter()
    const pathname = usePathname()
    const zone = useDisplayTimeZone()
    const search = auditListQueryString(query)
    // What the rows on screen answer: the query and the zone its days are read in.
    const key = `${search}|${zone ?? ''}`
    const [rows, setRows] = useState<AuditListItem[]>([])
    const [cursor, setCursor] = useState<string | null>(null)
    const [groups, setGroups] = useState<Page['groups']>([])
    const [actors, setActors] = useState<NonNullable<Page['actors']>>([])
    const [loadedFor, setLoadedFor] = useState<string | null>(null)
    const [failedFor, setFailedFor] = useState<string | null>(null)
    // Bumped by every first-page load, so an answer for an older query is dropped, never appended to the newer one.
    const sequence = useRef(0)

    const load = useCallback(
        async (after: string | null) => {
            const mine = after === null ? ++sequence.current : sequence.current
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
            if (page === null) {
                setFailedFor(key)
                if (after === null) {
                    setRows([])
                    setCursor(null)
                    setLoadedFor(key)
                }
                return
            }
            const { items, nextCursor } = page
            setRows((previous) => (after === null ? items : [...previous, ...items]))
            setCursor(nextCursor)
            setGroups(page.groups)
            if (page.actors) setActors(page.actors)
            setFailedFor(null)
            setLoadedFor(key)
        },
        [key, search, zone],
    )

    useEffect(() => {
        // `load` sets state only once the response lands: syncing with an external system, as the dashboard's refreshers.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load(null)
    }, [load])

    const current = loadedFor === key
    return (
        <AuditListScreen
            rows={current ? rows : []}
            query={query}
            groups={groups}
            actors={actors}
            hasMore={current && cursor !== null}
            loading={!current}
            failed={failedFor === key}
            onLoadMore={() => load(cursor)}
            onQueryChange={(next) => {
                const string = auditListQueryString(next)
                // The same filters again: the URL does not change, so read it again here (a failed page can be retried).
                if (string === search) return void load(null)
                router.replace((string ? `${pathname}?${string}` : pathname) as Route)
            }}
        />
    )
}
