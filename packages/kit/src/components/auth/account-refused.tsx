'use client'

import { Alert, Anchor, Button, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import type { AuthRefusal } from '../../ports/auth'

/**
 * The sign-in card's body for a person the identity provider has signed in but this app refuses
 * (`AuthPort.refusal`), whose `reason` it is given. `other-tenant` (the default): their account names another tenant,
 * or holds something that is not a tenant at all, so it is taken to belong to another site. It says so, and offers one
 * explicit sign-out. Never automatic: on a provider instance shared with another product, signing out ends the
 * person's session there too, which the copy says before they choose.
 *
 * `second-factor-required`: their session lacks a second factor the deployment requires. It says one is required, links
 * to the security page (`securityHref`; the default is relative to the sign-in page, so it keeps the locale), and
 * offers sign-out. An app's sign-in page normally redirects there itself.
 *
 * `onSignOut` answers whether the sign-out went through: `false` (or a rejection) shows the error and lets them try
 * again; anything else keeps the spinner while the page navigates (a reload, or the provider's own redirect).
 */
export function AccountRefused({
    onSignOut,
    reason = 'other-tenant',
    securityHref = 'security',
}: {
    onSignOut: () => void | Promise<boolean | void>
    reason?: AuthRefusal['reason'] | undefined
    securityHref?: string | undefined
}) {
    const t = useTranslations('auth')
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)

    async function signOut() {
        setBusy(true)
        setFailed(false)
        try {
            if ((await onSignOut()) === false) {
                setBusy(false)
                setFailed(true)
            }
        } catch {
            setBusy(false)
            setFailed(true)
        }
    }

    return (
        <Stack gap="sm" data-testid="account-refused">
            {reason === 'second-factor-required' ? (
                <>
                    <Text fw={600}>{t('securityPendingLead')}</Text>
                    <Anchor href={securityHref} size="sm" data-testid="account-refused-security">
                        {t('refusedSecurityLink')}
                    </Anchor>
                </>
            ) : (
                <>
                    <Text fw={600}>{t('refusedTitle')}</Text>
                    <Text size="sm">{t('refusedBody')}</Text>
                    <Text size="sm" c="gray.7">
                        {t('refusedSignOutNote')}
                    </Text>
                </>
            )}
            {failed ? (
                <Alert color="red" role="alert">
                    {t('refusedSignOutError')}
                </Alert>
            ) : null}
            <Button onClick={() => void signOut()} loading={busy} data-testid="account-refused-signout">
                {t('signOut')}
            </Button>
        </Stack>
    )
}
