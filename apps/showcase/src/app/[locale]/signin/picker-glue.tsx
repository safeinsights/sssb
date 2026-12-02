'use client'

import { PeoplePicker, pickerChallenge, type PickerPerson } from '@sssb/kit/components/auth/people-picker'
import { sameOriginPath } from '@sssb/kit/core/same-origin-path'

/** POSTs a sign-in to the dev sign-in route: a person, and the code of their second factor when it asked for one. */
function signIn(body: Record<string, string>): Promise<Response> {
    return fetch('/api/auth/dev-signin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
}

/** Client half of the simulated-mode sign-in: pick a person, give the code of their second factor when they have one, land wherever we came from. */
export function PickerGlue({ people, returnTo }: { people: PickerPerson[]; returnTo: string }) {
    function land(): true {
        window.location.assign(sameOriginPath(returnTo) ?? '/')
        return true
    }
    return (
        <PeoplePicker
            people={people}
            // `false` (or a rejection) tells the picker the sign-in failed, so its spinner clears; a challenge shows the
            // second step.
            onPick={async (personId) => {
                const response = await signIn({ personId })
                if (response.ok) return land()
                return pickerChallenge(await response.json().catch(() => null)) ?? false
            }}
            onVerify={async (personId, kind, code) => {
                const response = await signIn({ personId, code, kind })
                if (response.ok) return land()
                return response.status === 429 ? 'too-many-attempts' : false
            }}
        />
    )
}
