import { loadAppMessages } from '@sssb/app-config/messages'
import { hasLocale } from 'next-intl'
import { getRequestConfig } from 'next-intl/server'
import { loadFrameworkMessages, mergeMessages } from './messages'
import { routing } from './routing'
import { requestDisplayTimeZone } from '../server-lib/display-time-zone'

/**
 * next-intl's request config — registered from next.config.ts, which points the plugin at this file's
 * path inside the package. The catalog is COMPOSED at load: the framework's namespaces merged with the
 * app's, which arrive through the ADR-0012 seam (`@sssb/app-config/messages`) — the framework never reaches
 * the host's `messages/*.json` directly.
 */
// The merged tree is a pure function of the locale and the underlying JSON is static per build, so
// merge once per locale per process instead of re-walking the whole catalog on every request.
const mergedByLocale = new Map<string, ReturnType<typeof mergeMessages>>()

async function messagesFor(locale: string): Promise<ReturnType<typeof mergeMessages>> {
    const cached = mergedByLocale.get(locale)
    if (cached) return cached
    const [framework, app] = await Promise.all([loadFrameworkMessages(locale), loadAppMessages(locale)])
    const merged = mergeMessages(framework, app)
    mergedByLocale.set(locale, merged)
    return merged
}

export default getRequestConfig(async ({ requestLocale }) => {
    const requested = await requestLocale
    const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale

    // The display time zone (safeinsights/sssb#454): set only when a layer is, so with none next-intl keeps its own
    // default, the server's zone, exactly as before. A person's "use my browser's zone" is the browser's to resolve
    // (`DisplayTimeZone`, @sssb/kit/server-lib/display-time-zone); here it falls through to the layers below it.
    const { timeZone } = await requestDisplayTimeZone()
    return {
        locale,
        messages: await messagesFor(locale),
        ...(timeZone === undefined ? {} : { timeZone }),
    }
})
