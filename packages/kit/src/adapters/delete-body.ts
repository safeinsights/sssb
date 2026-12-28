import { processState } from '../core/process-state'

/**
 * Refuses a DELETE that carries a body on a simulated server that is not a hosted demo, so an app's author meets it in
 * `pnpm dev` and the e2e runs rather than on a deployment (safeinsights/sssb#1342). Behind `SssbApp`'s distribution
 * such a request has been seen to answer 403 (`The request signature we calculated does not match`) before the app was
 * reached, while the same body on a PATCH, and a DELETE without one, passed. Why is not established, so nothing here
 * says so.
 *
 * It runs in the request proxy (./proxy.ts), which sees every `/api` route, those under `webhooks/` and `service/`
 * included, where the cross-site guard does not run. What is deployed is left alone, a real build and a hosted demo
 * alike: behind `SssbApp` the request never reaches it, and an app served another way may take one.
 *
 * What says there is a body is the request's framing, never `request.body`: Next hands the proxy and a route handler a
 * stream for every DELETE, one without a body included (measured on 16.5.3). A `Content-Length` above zero is a body.
 * A `Transfer-Encoding` may frame an empty one, so that alone is read, from a clone. A browser's DELETE without a body
 * carries neither header.
 */
export async function refuseDeleteWithBody(request: Request): Promise<Response | null> {
    if (request.method !== 'DELETE' || !(await hasBody(request))) return null
    warnOnce(new URL(request.url).pathname)
    return Response.json({ error: 'delete-with-body', message: FIX }, { status: 400 })
}

const FIX =
    "A DELETE with a body has been refused behind SssbApp's distribution before the app sees it, so a simulated server " +
    'refuses it too. Name what is deleted in the path or the query string, or send a POST or a PATCH.'

async function hasBody(request: Request): Promise<boolean> {
    if (Number(request.headers.get('content-length')) > 0) return true
    if (request.headers.get('transfer-encoding') === null) return false
    return (await request.clone().arrayBuffer()).byteLength > 0
}

/** The paths already logged, so a screen that keeps calling logs its path once; bounded, since a client chooses them. */
const warned = processState('delete-body.refused:v1', () => new Set<string>())
const MAX_WARNED = 100

function warnOnce(pathname: string): void {
    if (warned.has(pathname) || warned.size >= MAX_WARNED) return
    warned.add(pathname)
    console.warn(`SSSB: refused DELETE ${JSON.stringify(pathname)}. ${FIX} (safeinsights/sssb#1342)`)
}
