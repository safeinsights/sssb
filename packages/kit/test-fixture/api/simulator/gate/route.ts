import { refuseCrossSiteAcceptingForms } from '@sssb/kit/server-lib/cross-site'
import { isSimulated } from '../../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE is the scan's simulated-only FORM route: a stand-in for something a browser posts a form to (a deployed
 * edge gate's password form), which `refuseCrossSite` would answer 415. It opens with the simulated-mode 404, which
 * makes it nothing in a real build and exempts it from authorize(...) under the `simulator/` prefix, and follows it
 * with `refuseCrossSiteAcceptingForms`, which keeps the cross-site rule and lets a form through. The scan accepts
 * that guard only right after the 404.
 */
export async function POST(request: Request): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    const refused = refuseCrossSiteAcceptingForms(request)
    if (refused) return refused
    return new Response(null, { status: 303, headers: { location: '/' } })
}
