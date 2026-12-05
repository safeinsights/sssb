import { setRequestLocale } from 'next-intl/server'
import type { ReactNode } from 'react'

/**
 * The pages a person reaches about their own account whether or not they are a user yet. It turns nobody away: where
 * the deployment requires a second factor (`params.auth.secondFactor`), a person whose session lacks one is signed out
 * to the rest of the app, and the security page here is where they set one up. A layout that redirected them, the
 * (protected) group's, would send them round to sign in and back for ever. Each page decides for itself.
 */
export default async function AccountLayout({
    children,
    params,
}: {
    children: ReactNode
    params: Promise<{ locale: string }>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    return children
}
