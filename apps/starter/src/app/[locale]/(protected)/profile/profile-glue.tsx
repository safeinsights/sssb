'use client'

import { useCallback, useEffect, useState } from 'react'
import { YourDataSection } from '@sssb/kit/components/personal-data/your-data-section'
import type { PersonalDataSelfView } from '@sssb/kit/core/personal-data-view'
import { StarterProfileScreen } from '@/components/profile-screen'

/** One POST with an empty or given JSON body; a refusal rejects, so the section keeps its state and shows its error. */
async function post(path: string, body: unknown = {}): Promise<void> {
    const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`POST ${path} answered ${response.status}`)
}

/** Reads the person's own "Your data" view; null when it could not be read (a flaky network is a page that waits). */
async function fetchView(): Promise<PersonalDataSelfView | null> {
    try {
        const response = await fetch('/api/personal-data')
        return response.ok ? ((await response.json()) as PersonalDataSelfView) : null
    } catch {
        return null
    }
}

/** How often the page asks again while a copy is being made or an erasure is held, in milliseconds. */
const REFRESH_MS = 10_000

export function ProfileGlue() {
    const [view, setView] = useState<PersonalDataSelfView | null>(null)

    const refresh = useCallback(async () => {
        const next = await fetchView()
        if (next) setView(next)
    }, [])

    useEffect(() => {
        // Sets state only once the response lands: the "sync with an external system" case.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refresh()
        const timer = setInterval(() => void refresh(), REFRESH_MS)
        return () => clearInterval(timer)
    }, [refresh])

    if (!view) return <StarterProfileScreen>{null}</StarterProfileScreen>
    return (
        <StarterProfileScreen>
            <YourDataSection
                view={view}
                onRequestExport={async () => {
                    await post('/api/personal-data/export')
                    await refresh()
                }}
                onDownload={() => {
                    if (view.export) {
                        window.location.assign(`/api/personal-data/export/${view.export.requestId}/download`)
                    }
                }}
                onRequestErase={async (confirm) => {
                    await post('/api/personal-data/erase', { confirm })
                    await refresh()
                }}
                onCancelErase={async () => {
                    if (!view.erase) return
                    await post(`/api/personal-data/requests/${view.erase.requestId}/cancel`)
                    await refresh()
                }}
            />
        </StarterProfileScreen>
    )
}
