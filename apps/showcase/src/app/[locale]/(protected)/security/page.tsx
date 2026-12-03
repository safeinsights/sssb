import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { SecurityGlue } from './security-glue'

/**
 * The person's own second factor: set up, remove and renew an authenticator app and its backup codes. It reads only
 * the session: everything the screen changes is the signed-in person's own, and the screen's client names no account.
 * Real mode mounts the framework's screen over the identity provider's client; simulated mode over the Simulator's.
 */
export default async function SecurityPage({ params }: { params: Promise<{ locale: string }> }) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    // The user's own state, passed through as the adapter gives it: the screen reads an absent one as no factor.
    if (!isSimulated) {
        const { RealSecurityScreen } = await import('@sssb/kit/adapters/real/security-form')
        return <RealSecurityScreen initial={user.secondFactor} />
    }
    return <SecurityGlue initial={user.secondFactor} />
}
