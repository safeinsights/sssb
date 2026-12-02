import { auth, db } from '@sssb/kit/adapters/index'
import { authorize, canInActiveOrg } from '@sssb/kit/authz/authorize'
import { PERSONAL_DATA_PAUSE_REASONS } from '@sssb/kit/core/personal-data-view'
import { getPersonalDataRequest } from '@sssb/kit/db/personal-data'
import { ForbiddenError, NotFoundError } from '@sssb/kit/ports/errors'
import { pauseRequest } from '@sssb/kit/server-lib/personal-data'
import { personalDataDeps, sessionActor, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { readJsonObject, requireUuidParam, withPortErrors } from '../../../../respond'

/**
 * Pauses an erasure with a reason code. An operator pauses a waiting or held one; the admin of a team the person is in
 * pauses a held one, as that team, to take over the person's work before it goes (never an erasure of themselves). Who
 * may depends on the request (its state, whom it is about), so it is read first, and a missing request, one this person
 * may not pause, and one about someone outside the admin's team are the one 404.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const { reason } = await readJsonObject(request)
        // Judged before any request is looked up: it depends on the body alone, so it answers alike for every id.
        if (typeof reason !== 'string' || !(PERSONAL_DATA_PAUSE_REASONS as readonly string[]).includes(reason)) {
            return Response.json({ error: 'invalid-payload' }, { status: 400 })
        }
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        const found = await getPersonalDataRequest(db, scope.tenantId, id)
        if (!found || found.kind !== 'erase') throw new NotFoundError()
        try {
            authorize(user, scope.orgId, 'pause', {
                type: 'PersonalDataRequest',
                orgId: scope.orgId,
                ownerId: found.subjectUserId ?? undefined,
                requestState: found.state,
            })
        } catch (error) {
            throw error instanceof ForbiddenError ? new NotFoundError() : error
        }
        const operator = canInActiveOrg(user, 'approve', 'PersonalDataRequest')
        try {
            const paused = await pauseRequest(personalDataDeps(), {
                tenantId: scope.tenantId,
                requestId: id,
                actor: sessionActor(user),
                reason,
                ...(operator ? { by: 'operator' as const } : { by: 'team-admin' as const, orgId: scope.orgId }),
            })
            return Response.json({ ok: true, requestId: paused.id, state: paused.state })
        } catch (error) {
            // The service checks a team admin's pause names a member of their team, which the ability cannot see: that
            // refusal is the one 404 too, so a person outside the admin's team cannot be told from a missing request.
            throw !operator && error instanceof ForbiddenError ? new NotFoundError() : error
        }
    })
}
