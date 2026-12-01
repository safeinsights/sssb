import { auth } from '@sssb/kit/adapters/index'
import { withPortErrors } from '../../respond'

/**
 * Ends the session. `withPortErrors` refuses a cross-site or non-JSON POST, so a page on a sibling subdomain, which the
 * browser sends the session cookie with, cannot sign a person out with no click. That matters most on an
 * identity-provider instance shared with another product, whose session it may also end.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        await auth.signOut()
        return Response.json({ ok: true })
    })
}
