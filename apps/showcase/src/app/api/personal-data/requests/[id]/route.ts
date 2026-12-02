import { auth, db } from '@sssb/kit/adapters/index'
import { authorize, canInActiveOrg } from '@sssb/kit/authz/authorize'
import type { PersonalDataHeldNotice } from '@sssb/kit/core/personal-data-view'
import { getPersonalDataRequest } from '@sssb/kit/db/personal-data'
import { ForbiddenError, NotFoundError } from '@sssb/kit/ports/errors'
import { sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { requireUuidParam, withPortErrors } from '../../../respond'

/**
 * What a held notice's page shows: the erasure that is held, for an operator, or for the admin of a team the person is
 * in (the one who may pause it). Anyone else, a request that is not held, one that is not an erasure, and one that does
 * not exist are answered alike: the same 404, so no id and no person can be probed through this page.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        const found = await getPersonalDataRequest(db, scope.tenantId, id)
        if (!found || found.kind !== 'erase' || found.state !== 'held' || found.subjectUserId === null) {
            throw new NotFoundError()
        }
        // Who may pause it may see it: the operators, and an admin of a team the person is an active member of.
        try {
            authorize(user, scope.orgId, 'pause', {
                type: 'PersonalDataRequest',
                orgId: scope.orgId,
                ownerId: found.subjectUserId,
                requestState: found.state,
            })
        } catch (error) {
            throw error instanceof ForbiddenError ? new NotFoundError() : error
        }
        // The ability knows the admin manages the active team, not that the person belongs to it: the team's own member
        // list does. An operator needs no membership, and is shown the address the request holds.
        const members = await auth.listMembers(user.orgSlug)
        const member = members.find((m) => m.status === 'active' && m.id === found.subjectUserId)
        const operator = canInActiveOrg(user, 'approve', 'PersonalDataRequest')
        if (!member && !operator) throw new NotFoundError()
        const notice: PersonalDataHeldNotice = {
            requestId: found.id,
            email: member?.email ?? found.subjectEmails?.[0] ?? '',
            holdUntil: found.holdUntil ?? '',
        }
        return Response.json({ notice })
    })
}
