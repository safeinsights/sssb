import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { canInActiveOrg } from '@sssb/kit/authz/authorize'
import { PersonalDataGlue } from './personal-data-glue'

/**
 * The operators' page for personal-data requests. It reads nothing itself: every list and move goes through the app's
 * routes, each of which authorizes. A person who is not an operator is sent to the dashboard rather than shown a screen
 * whose every call would answer 403.
 */
export default async function PersonalDataPage({ params }: { params: Promise<{ locale: string }> }) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    if (!canInActiveOrg(user, 'approve', 'PersonalDataRequest')) redirect(`/${locale}/dashboard`)
    return <PersonalDataGlue simulated={isSimulated} locale={locale} />
}
