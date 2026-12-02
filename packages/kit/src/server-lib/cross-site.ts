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
 * (./simulator-api.ts) runs the guard where the scan cannot see it. A simulated-only route of an app's own that must
 * take a form opens with {@link refuseCrossSiteAcceptingForms} instead, after its simulated-mode 404.
 */
export function refuseCrossSite(request: Request): Response | null {
    return refuse(request, JSON_ONLY)
}

/**
 * The cross-site guard of a SIMULATED-ONLY route that stands in for something a browser posts a form to (a deployed
 * edge gate's password form, say): `refuseCrossSite`'s first rule unchanged, a 403 to a mutation whose
 * `Sec-Fetch-Site` is present and neither `same-origin` nor `none`, and its second relaxed to let a form through: a
 * POST, PUT or PATCH whose `Content-Type` is `application/json`, `application/x-www-form-urlencoded` or
 * `multipart/form-data` passes, any other (`text/plain` included, and none) is 415 `{ error: 'json-or-form-only' }`.
 *
 * What the relaxation gives up: a browser sends `Sec-Fetch-Site` only to a potentially trustworthy origin (HTTPS, or
 * localhost), and a browser older than the major ones' March 2023 releases sends none. Over plain HTTP to another host
 * (a dev server reached by its LAN address, a simulated build hosted without TLS), or from such a browser, a form a page
 * on another origin posts reaches the route, with the simulated session's cookie when that page is same-site.
 * That is why the conformance suite's `authz-mutations` check accepts it only in a route whose handler opens with the
 * simulated-mode 404 (`if (!isSimulated) return …`), which is nothing in a real build, and in no other: anywhere else a
 * mutation opens with `refuseCrossSite`, directly or through `withPortErrors` (`@sssb/kit/authz/route-policy`,
 * `MUTATION_GUARD`). A simulated build can be hosted, so the cross-site rule stays.
 */
export function refuseCrossSiteAcceptingForms(request: Request): Response | null {
    return refuse(request, JSON_OR_FORM)
}

interface BodyRule {
    types: ReadonlySet<string>
    error: string
}

const JSON_ONLY: BodyRule = { types: new Set(['application/json']), error: 'json-only' }
const JSON_OR_FORM: BodyRule = {
    types: new Set(['application/json', 'application/x-www-form-urlencoded', 'multipart/form-data']),
    error: 'json-or-form-only',
}

function refuse(request: Request, body: BodyRule): Response | null {
    const method = request.method.toUpperCase()
    if (!MUTATING.has(method)) return null
    const site = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
    if (site !== undefined && site !== 'same-origin' && site !== 'none') {
        return Response.json({ error: 'cross-site' }, { status: 403 })
    }
    if (method !== 'DELETE' && !body.types.has(mediaType(request.headers.get('content-type')))) {
        return Response.json({ error: body.error }, { status: 415 })
    }
    return null
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * The media type of a `Content-Type`, lowercased, without its parameters (`; charset=utf-8`, `; boundary=…`), or `''`
 * when there is none. Compared whole, so `application/json-seq` is not `application/json`.
 */
function mediaType(header: string | null): string {
    if (header === null) return ''
    const [type = ''] = header.split(';', 1)
    return type.trim().toLowerCase()
}
