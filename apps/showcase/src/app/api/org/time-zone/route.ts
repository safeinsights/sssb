import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { isIanaTimeZone } from '@sssb/kit/core/time-zone'
import { orgTimeZone, setOrgTimeZone } from '@sssb/kit/db/org-time-zone'
import { resolveOrgContext } from '../../org-context'
import { readJsonObject, withPortErrors } from '../../respond'

/**
 * The active org's display time zone (safeinsights/sssb#454): the org layer, shown to every member who has not chosen
 * their own. GET reads it for any member of the org; PUT sets it (`{ timeZone: 'America/Chicago' }`) or clears it
 * (`{ timeZone: null }`, the deployment's default then applies), for the org's admins alone.
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'read', { type: 'Org', orgId: user.orgSlug })
        const resolved = await resolveOrgContext(user)
        if (resolved instanceof Response) return resolved
        return Response.json({ timeZone: await orgTimeZone(db, resolved.tenantId, resolved.orgId) })
    })
}

export async function PUT(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        // Anchored to the active org's slug, as the invite route's Membership check is: Org.update admits its admins.
        authorize(user, user.orgSlug, 'update', { type: 'Org', orgId: user.orgSlug })
        const body = await readJsonObject(request)
        const timeZone = body.timeZone === null || body.timeZone === '' ? null : body.timeZone
        if (timeZone !== null && !isIanaTimeZone(timeZone)) {
            return Response.json({ error: 'invalid-time-zone' }, { status: 400 })
        }
        const resolved = await resolveOrgContext(user)
        if (resolved instanceof Response) return resolved
        const saved = await setOrgTimeZone(db, { ...resolved, timeZone, actorUserId: user.id })
        if (!saved) return Response.json({ error: 'unknown org' }, { status: 404 })
        return Response.json(saved)
    })
}
