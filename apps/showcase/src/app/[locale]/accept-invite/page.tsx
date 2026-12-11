import { setRequestLocale } from 'next-intl/server'
import { AcceptInvitationPage, type AcceptInviteSearch } from '@sssb/kit/server-lib/accept-invite-page'

/**
 * Where an invitation's link lands (`/<locale>/accept-invite`): public, outside `(protected)`, since holding the link
 * is what lets a person accept before they are a member. SSSB's page shows the simulated world's form or, in real
 * mode, the identity provider's ticket sign-up.
 *
 * Legal links (terms, privacy notice, copyright) are yours to add, as on the sign-in page: give `AcceptInvitationPage`
 * `legal={<LegalLinks />}`, a `'use client'` component of your own under `src/components`.
 */
export default async function AcceptInvitePage({
    params,
    searchParams,
}: {
    params: Promise<{ locale: string }>
    searchParams: Promise<AcceptInviteSearch>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    return <AcceptInvitationPage locale={locale} search={await searchParams} />
}
