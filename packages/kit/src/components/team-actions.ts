'use client'

import { useTranslations } from 'next-intl'
import { useState } from 'react'

/**
 * The calls `OrgScreen`'s team controls make, against SSSB's team handlers mounted where
 * `@sssb/kit/server-lib/team-handlers` says (`/api/org/invites`, `/api/org/invites/[id]`, `/api/org/members/[id]`,
 * `/api/org`; safeinsights/sssb#123), with each refusal said in the screen's copy. Spread the result onto `OrgScreen`:
 *
 *     const team = useTeamActions({ run, onChanged: () => router.refresh() })
 *     <OrgScreen … {...team} />
 *
 * `run` is the app's step-up (`useSecondFactorStepUp`'s `run`): inviting, changing a role and removing a member may
 * be asked for a recent second factor, and `run` asks for it and makes the call once more. `onChanged` runs after a
 * change the server accepted, to read the member list again (a server-rendered page: `router.refresh()`). Every
 * callback rejects on a refusal, after setting the matching error, as the screen expects.
 */
export function useTeamActions({
    run,
    onChanged,
    base = '/api/org',
}: {
    run: (call: () => Promise<Response>) => Promise<Response>
    onChanged: () => void
    /** Where the handlers are mounted, when not under `/api/org`. */
    base?: string
}) {
    const t = useTranslations('org')
    const [error, setError] = useState<string | null>(null)
    const [memberError, setMemberError] = useState<string | null>(null)
    const [renameError, setRenameError] = useState<string | null>(null)

    const send = (method: string, path: string, body?: unknown): Promise<Response> =>
        fetch(`${base}${path}`, {
            method,
            ...(body === undefined
                ? {}
                : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        })

    /** The server's `{ error }` code, or undefined when the body says none. */
    const codeOf = async (response: Response): Promise<string | undefined> =>
        ((await response.json().catch(() => ({}))) as { error?: string }).error

    /** A member or invitation change: the failure said under the member list, the list read again on success. */
    async function memberChange(call: () => Promise<Response>): Promise<void> {
        setMemberError(null)
        const response = await call()
        if (!response.ok) {
            const code = await codeOf(response)
            setMemberError(code === 'last-admin' ? t('lastAdmin') : t('actionFailed'))
            throw new Error(code ?? `answered ${response.status}`)
        }
        onChanged()
    }

    const member = (id: string) => `/members/${encodeURIComponent(id)}`

    return {
        error,
        memberError,
        renameError,
        onInvite: async (invite: { email: string; role: string }) => {
            setError(null)
            const response = await run(() => send('POST', '/invites', invite))
            if (!response.ok) {
                const code = await codeOf(response)
                setError(code === 'duplicate' ? t('inviteDuplicate') : t('inviteFailed'))
                throw new Error(code ?? 'invite failed')
            }
            onChanged()
        },
        onChangeRole: (memberId: string, role: string) =>
            memberChange(() => run(() => send('PUT', member(memberId), { role }))),
        onRemove: (memberId: string) => memberChange(() => run(() => send('DELETE', member(memberId)))),
        onRevoke: (inviteId: string) => memberChange(() => send('DELETE', `/invites/${encodeURIComponent(inviteId)}`)),
        onRename: async (name: string) => {
            setRenameError(null)
            const response = await send('PUT', '', { name })
            if (!response.ok) {
                const code = await codeOf(response)
                setRenameError(code === 'invalid-name' ? t('renameInvalid') : t('actionFailed'))
                throw new Error(code ?? 'rename failed')
            }
            onChanged()
        },
    }
}
