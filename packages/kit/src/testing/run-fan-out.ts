import { createTranslator } from 'next-intl'
import { assertSendableMessage } from '../adapters/email-message'
import type { Locale } from '../core/locale'
import type { NotificationKind, NotificationPayload } from '../core/notifications'
import { loadMessages } from '../i18n/load'
import type { DbPort } from '../ports/db'
import type { EmailMessage } from '../ports/email'
import type { JobNotifier } from '../ports/jobs'
import type { NotifyDeps, NotifyFailure } from '../server-lib/notify'
import type { SmsMessage } from '../server-lib/sms'

/**
 * `runFanOut` (`@sssb/kit/testing`, safeinsights/sssb#1271): an app's own test proves with it that a change of its own
 * tells whom it should. It runs SSSB's real fan-out (`@sssb/kit/server-lib/notify`): the recipient's preferences, the
 * app's channels, the app's copy in the app's catalog, SSSB's email template or the app's. The bell's rows are written to
 * the database the test hands it; the mail and the SMS are kept and handed back, and nothing is sent.
 *
 * A server isolates each channel on purpose: a mail that cannot be made is a line in its log, and the request answers as
 * if nothing happened. Here such a failure fails the test, naming the channel and the cause.
 */

/** One row the fan-out wrote for the bell. */
export interface FanOutNotice {
    tenantId: string
    orgId: string
    recipientUserId: string
    kind: NotificationKind
    payload: NotificationPayload
}

/**
 * What a fan-out did, each list oldest first. Somebody nobody told is in none of them, and that is no failure: they are not
 * an active member, they are the one the call excludes, or their preferences turn the kind off.
 */
export interface FanOutResult {
    /** The bell's rows. */
    notices: FanOutNotice[]
    /** The emails, as the email port is handed them: `to`, `subject`, `html`, `text`. */
    mail: EmailMessage[]
    /** The SMS messages, as the app's channel is handed them. Empty unless the app delivers on `sms`. */
    sms: SmsMessage[]
}

/** What the code under test notifies through: one of the two, whichever it takes. */
export interface FanOutNotifier {
    /** For code that calls `notifyMember` or `notifyAdmins`: in place of what `makeNotifyDeps()` answers. */
    deps: NotifyDeps
    /** For a job handler, as its `ctx.notify`. */
    notify: JobNotifier
}

/** Where the fan-out runs, and in what language it writes. */
export interface FanOutOptions {
    /** The simulated database (`fakeDb` from `@sssb/kit/adapters/fake/db`), or another port over the app's migrated schema. */
    db: DbPort
    /** The language every recipient reads. The app's default locale unless given, as a deployment sends mail. */
    locale?: Locale
}

const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

const failureLine = ({ channel, kind, recipientUserId, cause }: NotifyFailure): string =>
    `${kind} to ${recipientUserId}, ${channel === null ? 'before any channel' : `on ${channel}`}: ${reason(cause)}`

/** The bell's rows of `ids`, in that order. Read on the owner's handle: any recipient's, in any tenant. */
async function bellRows(db: DbPort, ids: readonly string[]): Promise<FanOutNotice[]> {
    if (ids.length === 0) return []
    const rows = await db
        .getDb()
        .selectFrom('notifications')
        .select(['id', 'tenant_id', 'org_id', 'recipient_user_id', 'kind', 'payload'])
        .where('id', 'in', ids)
        .execute()
    // Not by `created_at`: the rows of one call to several people can share a millisecond.
    return ids.flatMap((id) =>
        rows
            .filter((row) => row.id === id)
            .map((row) => ({
                tenantId: row.tenant_id,
                orgId: row.org_id,
                recipientUserId: row.recipient_user_id,
                kind: row.kind as NotificationKind,
                payload: row.payload as NotificationPayload,
            })),
    )
}

/**
 * Runs `produce`, the code that notifies, and answers the notices, the mail and the SMS its fan-out made:
 *
 *     const { notices, mail } = await runFanOut({ db: fakeDb }, ({ deps }) =>
 *         notifyMember(deps, { members, tenantId, orgId, recipientUserId: 'person-ada', kind: 'item.assigned', payload }),
 *     )
 *     expect(notices).toEqual([expect.objectContaining({ recipientUserId: 'person-ada', kind: 'item.assigned' })])
 *     expect(mail.map((message) => message.to)).toEqual(['ada@example.test'])
 *
 * `produce` hands `deps` or `notify` to the code under test, and awaits it: what is still running when it returns is not
 * seen. A channel that failed throws an `Error` with a line for each failure and the first one's error as its `cause`;
 * otherwise what `produce` throws is thrown.
 */
export async function runFanOut(
    { db, locale }: FanOutOptions,
    produce: (notifier: FanOutNotifier) => Promise<unknown>,
): Promise<FanOutResult> {
    // Loaded here, not with this module: the fan-out reads the app's jobs seam, which not every test of the suite loads.
    const { notifyAdmins, notifyMember } = await import('../server-lib/notify')
    const written: string[] = []
    const failures: NotifyFailure[] = []
    const mail: EmailMessage[] = []
    const sms: SmsMessage[] = []
    const deps: NotifyDeps = {
        db,
        email: {
            async send(message) {
                assertSendableMessage(message) // as every email adapter does
                mail.push(message)
            },
        },
        sms: async (message) => void sms.push(message),
        ...(locale !== undefined && { resolveLocale: () => locale }),
        harness: {
            async translator(of) {
                const t = createTranslator({
                    locale: of,
                    messages: await loadMessages(of),
                    // A server shows the key's path in the message's place and says so in its log.
                    onError: (error) => {
                        throw error
                    },
                })
                return t as unknown as (key: string, values?: Record<string, string>) => string
            },
            wrote: (id) => void written.push(id),
            failed(failure) {
                // An in-app failure is told twice, on its channel and as it leaves the fan-out.
                const told = failures.some(
                    ({ cause, recipientUserId }) =>
                        cause === failure.cause && recipientUserId === failure.recipientUserId,
                )
                if (failure.channel === null && told) return
                failures.push(failure)
            },
        },
    }
    let thrown: { error: unknown } | undefined
    try {
        await produce({
            deps,
            notify: { member: (input) => notifyMember(deps, input), admins: (input) => notifyAdmins(deps, input) },
        })
    } catch (error) {
        thrown = { error }
    }
    // First, since it is often why `produce` threw: an assertion in it on `notifyMember`'s answer, say.
    if (failures.length > 0) {
        const lines = failures.map(failureLine)
        if (thrown) lines.push(`and then the code under test threw: ${reason(thrown.error)}`)
        throw new Error(`the notification fan-out failed, which a server would only log:\n  ${lines.join('\n  ')}`, {
            cause: failures[0]!.cause,
        })
    }
    if (thrown) throw thrown.error
    return { notices: await bellRows(db, written), mail, sms }
}
