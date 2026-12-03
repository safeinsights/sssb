'use client'

import { useCallback, useEffect, useState } from 'react'
import type { SecondFactorState } from '@sssb/kit/core/second-factor'
import type { NotificationChannel, NotificationKind, NotificationPrefRow } from '@sssb/kit/core/notifications'
import { AcceptancesSection, type AcceptanceItem } from '@sssb/kit/components/agreements/acceptances-section'
import { ProfileScreen, type ProfileValues } from '@sssb/kit/components/profile-screen'
import { NotificationPrefsSection } from '@sssb/kit/components/notifications/notification-prefs-section'
import { YourDataSection } from '@sssb/kit/components/personal-data/your-data-section'
import type { PersonalDataSelfView } from '@sssb/kit/core/personal-data-view'

/** One POST with a JSON body; a refusal rejects, so the section keeps its state and shows its error. */
async function post(path: string, body: unknown = {}): Promise<void> {
    const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`POST ${path} answered ${response.status}`)
}

/** How often the section asks again, in milliseconds: a copy being made, or an erasure held, moves on without the person. */
const YOUR_DATA_REFRESH_MS = 10_000

export function ProfileGlue({
    initial,
    email,
    locales,
    locale,
    acceptances,
    secondFactor,
}: {
    initial: ProfileValues
    email: string
    locales: string[]
    locale: string
    acceptances: AcceptanceItem[]
    secondFactor: SecondFactorState
}) {
    const [prefs, setPrefs] = useState<NotificationPrefRow[]>([])
    const [yourData, setYourData] = useState<PersonalDataSelfView | null>(null)

    const refreshYourData = useCallback(async () => {
        try {
            const response = await fetch('/api/personal-data')
            if (response.ok) setYourData((await response.json()) as PersonalDataSelfView)
        } catch {
            // A flaky network is a section that waits for the next poll, not an unhandled rejection or a false error.
        }
    }, [])

    useEffect(() => {
        // Sets state only once the response lands: the "sync with an external system" case.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refreshYourData()
        const timer = setInterval(() => void refreshYourData(), YOUR_DATA_REFRESH_MS)
        return () => clearInterval(timer)
    }, [refreshYourData])

    const refreshPrefs = useCallback(async () => {
        const response = await fetch('/api/notification-prefs')
        if (!response.ok) return
        const data = (await response.json()) as { prefs: NotificationPrefRow[] }
        setPrefs(data.prefs)
    }, [])

    useEffect(() => {
        // refreshPrefs sets state only after an awaited fetch — the "sync with an external system" case.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refreshPrefs()
    }, [refreshPrefs])

    const onToggle = useCallback(
        async (kind: NotificationKind, channel: NotificationChannel, enabled: boolean) => {
            const response = await fetch('/api/notification-prefs', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ kind, channel, enabled }),
            })
            if (response.ok) await refreshPrefs()
        },
        [refreshPrefs],
    )

    return (
        <ProfileScreen
            initial={initial}
            email={email}
            locales={locales}
            secondFactor={secondFactor}
            onSecurity={() => window.location.assign(`/${locale}/security`)}
            onSave={async (values) => {
                const response = await fetch('/api/profile', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(values),
                })
                // A refusal (a name the auth adapter does not accept, say) rejects, so the screen keeps the form
                // and shows its error.
                if (!response.ok) throw new Error(`POST /api/profile answered ${response.status}`)
                if (values.locale !== locale) window.location.assign(`/${values.locale}/profile`)
            }}
            extraSection={
                <>
                    <NotificationPrefsSection prefs={prefs} onToggle={onToggle} />
                    <AcceptancesSection acceptances={acceptances} />
                    {yourData ? (
                        <YourDataSection
                            view={yourData}
                            onRequestExport={async () => {
                                await post('/api/personal-data/export')
                                await refreshYourData()
                            }}
                            onDownload={() => {
                                if (yourData.export) {
                                    window.location.assign(
                                        `/api/personal-data/export/${yourData.export.requestId}/download`,
                                    )
                                }
                            }}
                            onRequestErase={async (confirm) => {
                                await post('/api/personal-data/erase', { confirm })
                                await refreshYourData()
                            }}
                            onCancelErase={async () => {
                                if (!yourData.erase) return
                                await post(`/api/personal-data/requests/${yourData.erase.requestId}/cancel`)
                                await refreshYourData()
                            }}
                        />
                    ) : null}
                </>
            }
        />
    )
}
