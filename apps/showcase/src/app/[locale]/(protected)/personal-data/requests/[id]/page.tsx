import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth } from '@sssb/kit/adapters/index'
import { HeldNoticeGlue } from './held-notice-glue'

/**
 * The page a held notice links to. It reads nothing itself: the glue asks `/api/personal-data/requests/<id>`, which
 * answers only a person who may pause that erasure and says nothing of any other.
 */
export default async function HeldNoticePage({ params }: { params: Promise<{ locale: string; id: string }> }) {
    const { locale, id } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    return <HeldNoticeGlue requestId={id} />
}
