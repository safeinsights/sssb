import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { ProfileGlue } from './profile-glue'

/**
 * The signed-in person's profile: their data, which they may ask a copy of and erase. It reads nothing itself: the glue
 * asks `/api/personal-data`, which authorizes and answers for the session's own person alone.
 */
export default async function ProfilePage({ params }: { params: Promise<{ locale: string }> }) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    return <ProfileGlue simulated={isSimulated} locale={locale} />
}
