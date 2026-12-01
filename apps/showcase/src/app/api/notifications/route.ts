import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { getNotificationsForRecipient } from '@sssb/kit/db/notifications'
import { resolveTenantId } from '../org-context'
import { withPortErrors } from '../respond'

/**
 * The header bell's feed: the signed-in user's recent notifications plus their unread count,
 * RECIPIENT-scoped (a user only ever sees their own rows — an app-level filter on top of the tenant RLS
 * scope). Polled by the header glue on the house polling doctrine. The read is authorized with a
 * self-only Notification subject, as marking them read is (./read/route.ts), and the recipient filter is
 * the session's user id, never a client-supplied one. The client renders copy from kind+payload via the
 * shared notificationCopy mapper, so this route ships facts, not presentation strings.
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'read', { type: 'Notification', ownerId: user.id })
        const tenantId = await resolveTenantId(user)
        if (tenantId instanceof Response) return tenantId
        const { items, unread } = await getNotificationsForRecipient(db, tenantId, user.id)
        return Response.json({ items, unread })
    })
}
