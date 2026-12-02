import { authorize } from '@sssb/kit/authz/authorize'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { withPortErrors } from '../../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE covers a FRAMEWORK capability every app inherits (inviting someone to a team): the subject
 * is a Membership, so the authorization is a real cross-actor check rather than a self-service one.
 */
const CALLER: AuthUser = {
    id: 'fixture-lead',
    name: 'Ada Keeper',
    email: 'ada.keeper@example.test',
    emailVerified: true,
    role: 'admin',
    locale: 'en',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}

export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        authorize(CALLER, 'depot', 'create', { type: 'Membership', orgId: 'depot' })
        return Response.json({ ok: true })
    })
}
