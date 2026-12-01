import { authorize } from '@sssb/kit/authz/authorize'
import { auth, listDockets, llm, withPortErrors } from '../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../dockets/route.ts for what this tree is.
 *
 * THIS FILE is the scan's MODEL-CALLING READ: a route that hands the org's rows to the LLM port. It used to back an
 * `assistant/route.ts` exemption ("a stateless LLM call"), which passed such a route with no `authorize(...)`, so a
 * person placed in the org with no standing could read its rows through the model (safeinsights/sssb#362). The
 * exemption is gone: a model call over org data is an org-scoped read like any other, and this route authorizes the
 * read before it reads, with the caller it resolved itself. It is a POST, so it opens with the cross-site guard
 * (`withPortErrors(request, …)`), as every mutating route does.
 *
 * `auth`, `listDockets`, `llm` and `withPortErrors` are imported from ../stand-ins.ts, for the reason given there.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'read', { type: 'Docket', orgId: user.orgSlug })
        const dockets = await listDockets(user.orgSlug)
        const { text } = await llm.complete({
            purpose: 'fixture-echo',
            messages: [{ role: 'user', content: JSON.stringify(dockets) }],
        })
        return Response.json({ text })
    })
}
