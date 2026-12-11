import { acceptInvite } from '@sssb/kit/adapters/fake/auth'
import { isSimulated } from '@sssb/kit/adapters/index'
import { acceptInviteRequest, recordJoinAcceptances } from '@sssb/kit/server-lib/accept-invite'
import { readJsonObject, withPortErrors } from '../../respond'

/**
 * Accepting an invitation in the simulated world: `{ inviteId, name, locale? }` from the accept page. The new person is
 * signed in, or an account that already holds the invited address joins the team. 404 outside simulated mode, first
 * line: there the identity provider's own ticket sign-up accepts. Holding the invitation's id is what authorizes it,
 * before any membership exists, which SSSB's authorization scan holds this route to (a call to `acceptInvite`).
 */
export async function POST(request: Request): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    return withPortErrors(request, async () => {
        const accepted = acceptInviteRequest(await readJsonObject(request))
        if (!accepted) return Response.json({ error: 'invalid request' }, { status: 400 })
        await recordJoinAcceptances(await acceptInvite(accepted.inviteId, accepted.profile))
        return Response.json({ ok: true })
    })
}
