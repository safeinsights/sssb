'use client'

import { useTranslations } from 'next-intl'
import { useState, type ReactNode } from 'react'
import { AcceptInviteScreen, type AcceptInviteState } from './accept-invite-screen'

/**
 * The simulated world's accept-invitation screen, wired to the app's accept route (`/api/auth/accept-invite`): the
 * name, and the locale the page is in, so the new person starts life in the language they accepted in. Accepting signs
 * them in, and the page moves to the dashboard. Rendered by `AcceptInvitationPage`
 * (`@sssb/kit/server-lib/accept-invite-page`) in simulated mode.
 */
export function AcceptInviteGlue({
    locale,
    state,
    legal,
}: {
    locale: string
    state: AcceptInviteState
    legal?: ReactNode
}) {
    const t = useTranslations('acceptInvite')
    const [error, setError] = useState<string | null>(null)

    async function handleAccept(values: { name: string }) {
        if (state.kind !== 'valid') return
        setError(null)
        const response = await fetch('/api/auth/accept-invite', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ inviteId: state.inviteId, name: values.name, locale }),
        })
        if (response.ok) {
            window.location.assign(`/${locale}/dashboard`)
            return
        }
        setError(t('acceptError'))
    }

    return (
        <AcceptInviteScreen
            state={state}
            error={error}
            onAccept={handleAccept}
            onSignIn={() => window.location.assign(`/${locale}/signin`)}
            legal={legal}
        />
    )
}
