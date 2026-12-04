import type { Route } from 'next'
import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { sameOriginPath } from '@sssb/kit/core/same-origin-path'
import { SecurityGlue } from './security-glue'

/**
 * The person's own second factor: set up, remove and renew an authenticator app and its backup codes. It reads only
 * the session: everything the screen changes is the signed-in person's own, and the screen's client names no account.
 * Where the deployment requires a second factor, it also serves a person whose session lacks one
 * (`auth.pendingSecondFactor`), who is signed out to the rest of the app, and takes them on to `returnTo`.
 * Real mode mounts the framework's screen over the identity provider's client; simulated mode over the Simulator's.
 */
export default async function SecurityPage({
    params,
    searchParams,
}: {
    params: Promise<{ locale: string }>
    searchParams: Promise<{ returnTo?: string }>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    const pending = user ? null : await auth.pendingSecondFactor?.()
    const person = user ?? pending
    if (!person) redirect(`/${locale}${auth.signInPath()}` as Route)
    const { returnTo } = await searchParams
    // Only a pending person is on the way somewhere: a path on this origin, else the dashboard.
    const target = pending ? (sameOriginPath(returnTo) ?? `/${locale}/dashboard`) : undefined
    // Their own state, passed through as the adapter gives it: the screen reads an absent one as no factor.
    if (!isSimulated) {
        const { RealPendingSecurityScreen } = await import('@sssb/kit/adapters/real/pending-security-screen')
        return (
            <RealPendingSecurityScreen
                initial={person.secondFactor}
                returnTo={target}
                signInHref={`/${locale}/signin`}
                homeHref={`/${locale}/dashboard`}
            />
        )
    }
    return <SecurityGlue initial={person.secondFactor} returnTo={target} locale={locale} />
}
