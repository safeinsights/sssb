import { refuseCrossSiteAcceptingForms } from '@sssb/kit/server-lib/cross-site'
import { isSimulated } from '../../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE is the scan's simulated-only form route that also takes a SIBLING HOST's same-site form navigation: an app
 * serving many hosts under one parent domain (`<name>.pages.localhost` here), where a page on one posts a form to another. It
 * is ../gate/route.ts with the guard's one option, `{ siblingsOf: 'pages.localhost' }`, a literal parent domain the scan reads
 * and checks; the scan accepts the option only in this position, right after the simulated-mode 404.
 */
export async function POST(request: Request): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    const refused = refuseCrossSiteAcceptingForms(request, { siblingsOf: 'pages.localhost' })
    if (refused) return refused
    return new Response(null, { status: 303, headers: { location: '/' } })
}
