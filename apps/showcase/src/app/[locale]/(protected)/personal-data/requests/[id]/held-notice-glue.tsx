'use client'

import { useEffect, useState } from 'react'
import { PersonalDataHeldNoticeScreen } from '@sssb/kit/components/personal-data/held-notice-screen'
import type { PersonalDataHeldNotice } from '@sssb/kit/core/personal-data-view'

/**
 * What a held notice's link opens: the erasure held for someone in the admin's team, with a pause. The route answers 404
 * to anyone who may not act on it, and the screen then says only that there is nothing to do.
 */
export function HeldNoticeGlue({ requestId }: { requestId: string }) {
    const [notice, setNotice] = useState<PersonalDataHeldNotice | null>(null)
    const [loaded, setLoaded] = useState(false)
    const [paused, setPaused] = useState(false)

    useEffect(() => {
        // Sets state only once the response lands: the "sync with an external system" case.
        void fetch(`/api/personal-data/requests/${encodeURIComponent(requestId)}`)
            .then(async (response) =>
                response.ok ? ((await response.json()) as { notice: PersonalDataHeldNotice }).notice : null,
            )
            .catch(() => null)
            .then((next) => {
                setNotice(next)
                setLoaded(true)
            })
    }, [requestId])

    if (!loaded) return null
    return (
        <PersonalDataHeldNoticeScreen
            notice={notice}
            paused={paused}
            onPause={async (reason) => {
                const response = await fetch(`/api/personal-data/requests/${encodeURIComponent(requestId)}/pause`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ reason }),
                })
                if (!response.ok) throw new Error(`pause answered ${response.status}`)
                setPaused(true)
            }}
        />
    )
}
