import { loadAppMessages } from '@sssb/app-config/messages'
import { composeMessages, loadFrameworkMessages, type MessageTree } from './messages'

/**
 * The composed catalog for one locale on the server: the framework's, with the app's (through the ADR-0012 seam,
 * `@sssb/app-config/messages`) over it. Every server load site reads its catalog here, so an app's key wins over the
 * framework's in every one (safeinsights/sssb#517). Internal: not a published subpath.
 */
export async function loadMessages(locale: string): Promise<MessageTree> {
    const [framework, app] = await Promise.all([loadFrameworkMessages(locale), loadAppMessages(locale)])
    return composeMessages({ framework, app })
}
