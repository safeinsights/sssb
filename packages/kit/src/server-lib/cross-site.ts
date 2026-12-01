/**
 * The cross-site guard every cookie-authenticated mutation runs first: `refuseCrossSite(request)` answers a
 * request a page on another origin could have made the browser send, or returns null.
 *
 * Why: a person's session is a cookie the browser attaches by itself. A page on another origin of the same site (a
 * sibling subdomain under the same registrable domain, such as another product on a shared identity-provider instance)
 * can make the browser send a POST with that cookie, `SameSite=Lax` notwithstanding, and without a CORS preflight when
 * the body is `text/plain`, a form or multipart (the "simple" content types). Such a request runs as the person.
 *
 * Two rules, either of which refuses:
 *
 * - `Sec-Fetch-Site` present and neither `same-origin` nor `none` (`same-site` and `cross-site` are another origin):
 *   403 `{ error: 'cross-site' }`, for POST, PUT, PATCH and DELETE. A browser sends the header only to a potentially
 *   trustworthy origin (HTTPS, or localhost), and every major browser has sent it since March 2023 (MDN,
 *   "Sec-Fetch-Site"); a machine caller (a webhook sender, a service caller, curl) sends none, and is not refused by
 *   this rule.
 * - A POST, PUT or PATCH whose `Content-Type` is not `application/json` (parameters such as `charset` allowed): 415
 *   `{ error: 'json-only' }`. A browser preflights any other content type cross-origin, and the preflight fails while
 *   no route answers it with `Access-Control-Allow-Origin` and credentials, as none of SSSB's apps' routes does. This
 *   is what holds for a browser that sends no `Sec-Fetch-Site`. A body-less POST says `application/json` too.
 *
 * A read (GET, HEAD, OPTIONS) passes: it must change nothing, and a cross-site navigation to a page is legitimate. A
 * DELETE needs no content type: a browser preflights it cross-origin whatever it carries.
 *
 * Where it runs: the app's `withPortErrors(request, fn)` (in `src/app/api/respond.ts`) calls it before anything else,
 * so every route written to the app guide's pattern inherits it, and the conformance suite's `authz-mutations` check
 * fails a mutating handler that does not open with it, directly or as `return withPortErrors(request, …)`
 * (`@sssb/kit/authz/route-policy`, `MUTATION_GUARD`). Routes a machine authenticates (`webhooks/`, `service/`) do not
 * take it: their callers send no cookie, and Mailgun posts a form. The check also spares two simulated-mode files:
 * `storage-upload`, which takes a form or a file's bytes, and the Simulator's catch-all, whose handler
 * (./simulator-api.ts) runs the guard where the scan cannot see it.
 */
export function refuseCrossSite(request: Request): Response | null {
    const method = request.method.toUpperCase()
    if (!MUTATING.has(method)) return null
    const site = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
    if (site !== undefined && site !== 'same-origin' && site !== 'none') {
        return Response.json({ error: 'cross-site' }, { status: 403 })
    }
    if (method !== 'DELETE' && !isJsonContentType(request.headers.get('content-type'))) {
        return Response.json({ error: 'json-only' }, { status: 415 })
    }
    return null
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** `application/json`, with or without parameters (`; charset=utf-8`), and nothing else: not `application/json-seq`. */
function isJsonContentType(header: string | null): boolean {
    if (header === null) return false
    const [type = ''] = header.split(';', 1)
    return type.trim().toLowerCase() === 'application/json'
}
