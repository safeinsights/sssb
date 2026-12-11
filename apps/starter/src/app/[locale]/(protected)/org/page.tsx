import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { authorize, canInActiveOrg } from '@sssb/kit/authz/authorize'
import { teamScreenProps } from '@sssb/kit/server-lib/team'
import { TeamGlue } from './team-glue'

/**
 * The team page: its members and pending invitations, and for its managers inviting, changing roles, removing members,
 * withdrawing invitations and renaming the team, through the routes under `src/app/api/org/`.
 */
export default async function TeamPage({ params }: { params: Promise<{ locale: string }> }) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    // A person with no standing in the team may not read its member list: their profile is theirs to see instead.
    if (!canInActiveOrg(user, 'read', 'Membership')) redirect(`/${locale}/profile`)
    authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })
    return <TeamGlue {...await teamScreenProps(user)} simulated={isSimulated} locale={locale} />
}
