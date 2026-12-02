import { authorize } from '@sssb/kit/authz/authorize'
import { requirePersonCaller } from '@sssb/kit/server-lib/person-caller'
import { badgeTokens, listDockets, withPortErrors } from '../../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../route.ts for what this tree is.
 *
 * THIS FILE is the scan's PERSON-CREDENTIAL route: a person may call it with the session or with a badge of the app's
 * own in a header, and SSSB's `requirePersonCaller` (@sssb/kit/server-lib/person-caller) resolves which, handed the
 * request it verifies. The scan takes its result for the caller only because it is that function, imported from that
 * module, with a verifier imported from another module (../../stand-ins.ts); an app's helper handed the request
 * is refused. The mutation still opens with the cross-site guard (the stand-in `withPortErrors`), as every one does:
 * the session caller's cookie needs it, and a badge caller sends a JSON body anyway.
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const caller = await requirePersonCaller(request, badgeTokens)
        authorize(caller.actor, 'read', { type: 'Docket', orgId: caller.org.id })
        return Response.json({ dockets: await listDockets(caller.org.id) })
    })
}

export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const { actor, org } = await requirePersonCaller(request, badgeTokens)
        authorize(actor, 'create', { type: 'Docket', orgId: org.id })
        return Response.json({ ok: true })
    })
}
