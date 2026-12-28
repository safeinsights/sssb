import { hasLocale } from 'next-intl'
import { getRequestConfig } from 'next-intl/server'
import { loadMessages } from './load'
import type { MessageTree } from './messages'
import { routing } from './routing'
import { requestDisplayTimeZone } from '../server-lib/display-time-zone'

/**
 * next-intl's request config — registered from next.config.ts, which points the plugin at this file's
 * path inside the package. The catalog is COMPOSED at load (`./load.ts`): the framework's, with the app's over it,
 * which arrives through the ADR-0012 seam (`@sssb/app-config/messages`) — the framework never reaches the host's
 * `messages/*.json` directly.
 */
// The composed catalog is a pure function of the locale and the underlying JSON is static per build, so
// compose once per locale in each copy of the kit instead of re-walking the whole catalog on every request. Not on the
// process (../core/process-state.ts), which a hot reload of an edited catalog would not replace.
const composedByLocale = new Map<string, MessageTree>()

async function messagesFor(locale: string): Promise<MessageTree> {
    const cached = composedByLocale.get(locale)
    if (cached) return cached
    const composed = await loadMessages(locale)
    composedByLocale.set(locale, composed)
    return composed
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
