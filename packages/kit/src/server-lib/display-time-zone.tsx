import { unstable_rethrow } from 'next/navigation'
import { cache, type ReactNode } from 'react'
import { auth, db } from '../adapters/index'
import { deploymentTimeZone } from '../adapters/display-time-zone'
import { DisplayTimeZoneProvider } from '../components/time-zone'
import { BROWSER_TIME_ZONE, resolveDisplayTimeZone } from '../core/time-zone'
import { orgTimeZoneForSlugs } from '../db/org-time-zone'
import type { AuthUser } from '../ports/auth'

/** The display zone the server resolved for this request, and whether the person asked for their browser's. */
export interface RequestDisplayTimeZone {
    /**
     * The person's own IANA setting, else their active org's, else the deployment's default; undefined when none is
     * set (SSSB then renders as it did before there was a display zone).
     */
    timeZone: string | undefined
    /** The person chose "use my browser's zone": the browser resolves it (`DisplayTimeZoneProvider`). */
    browser: boolean
}

/**
 * Resolves the display time zone for the current request (safeinsights/sssb#454), once per request: the signed-in
 * person's setting (`AuthUser.timeZone`), then their active org's (`organizations.time_zone`), then the deployment's
 * (`DISPLAY_TIME_ZONE`, from `params.ui.timeZone`). The layers are `@sssb/kit/core/time-zone`'s.
 *
 * Signed out, or where no session can be read (a request config rendered outside a request), only the deployment's
 * default applies. A malformed `DISPLAY_TIME_ZONE` throws, as a misconfigured deployment should, and so does a failed
 * read of the org's row.
 *
 * The org layer reads the active org's zone without `authorize`, as the theme is read: it is the display setting of
 * the org the session itself places the person in, and says nothing else about it.
 */
export const requestDisplayTimeZone = cache(async (): Promise<RequestDisplayTimeZone> => {
    const deployment = deploymentTimeZone()
    let user: AuthUser | null = null
    try {
        user = await auth.getCurrentUser()
    } catch (error) {
        // Next's own signals (a dynamic read during prerendering, a redirect) are Next's to handle.
        unstable_rethrow(error)
        // No session to read here (no request, or no provider middleware): the deployment's default alone.
    }
    const person = user?.timeZone
    // Outside the `try`: a database that cannot be read fails the request, as it does everywhere else, rather than
    // showing the page in another zone with nothing logged.
    const org = user ? await orgTimeZoneForSlugs(db, user.tenantSlug, user.orgSlug) : null
    const browser = person === BROWSER_TIME_ZONE
    return {
        timeZone: resolveDisplayTimeZone({ person: browser ? undefined : person, org, deployment }),
        browser,
    }
})

/**
 * Gives SSSB's screens, and the app's own, the display zone: the server's resolution, passed to
 * `DisplayTimeZoneProvider` (`@sssb/kit/components/time-zone`). The locale layout renders it inside next-intl's
 * provider, around everything that shows a time, the Simulator included:
 * `<NextIntlClientProvider><DisplayTimeZone>…</DisplayTimeZone></NextIntlClientProvider>`. next-intl's own zone comes
 * from SSSB's request config (`@sssb/kit/i18n/request`), which resolves the same layers.
 */
export async function DisplayTimeZone({ children }: { children: ReactNode }) {
    const { timeZone, browser } = await requestDisplayTimeZone()
    return (
        <DisplayTimeZoneProvider timeZone={timeZone} browser={browser}>
            {children}
        </DisplayTimeZoneProvider>
    )
}
