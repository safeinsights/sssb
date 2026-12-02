import { addressedHost, publicOrigin } from '../adapters/edge-headers'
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
 *
 * SIBLING HOSTS (`options.siblingsOf`). An app that serves many hosts under one parent domain, where a page on one
 * posts a form to another (`list.pages.localhost` to `page1.pages.localhost`), declares that parent, and a SAME-SITE
 * post is let through when it is a sibling's form navigation, and only then:
 *
 * - `Sec-Fetch-Mode` is `navigate` (a form submitted as a page load, never a `fetch`);
 * - the route itself was addressed on a host exactly one label under the parent (`addressedHost`: the `Host` the
 *   browser sent, or behind `SssbApp` the forwarded host; never `PUBLIC_ORIGIN`), so a build served on another domain
 *   takes no sibling's post whatever its literal says;
 * - `Origin` is `null`, or a host exactly one label under the parent (`http://list.pages.localhost:3100`) on the app's
 *   own scheme and port (`publicOrigin`'s);
 * - a `Referer`, if there is one, is likewise one label under the parent, on the app's own scheme and port.
 *
 * Any other same-site post is 403 `cross-site` as before; a cross-site one always is; `same-origin`, `none` and no
 * header behave as without the option. The parent is a literal the route writes, which the check reads, never a value
 * from the request (`parentDomainProblem` says what it may be). It is at least two labels: browsers treat a single
 * label, `localhost` included, as a public suffix, so `list.localhost` and `page1.localhost` are two sites and a post
 * between them is `cross-site` (measured in Chromium, 2026-12-02), which this option never lets through.
 *
 * What `Origin: null` gives up: a page that sends no referrer posts with `Origin: null`, which names no host, port or
 * depth, so for such a post the guard knows only that the browser called it same-site. The port and depth checks bind
 * only a page that names itself. Same-site is every host, at any depth and on any port, of the parent's site:
 *
 * - under `<app>.localhost` (`localhost` being a public suffix, `pages.localhost` is itself a site), a page served by
 *   any other program on the same machine on a host under `pages.localhost`, on any port, can post here;
 * - under a subdomain of a registrable domain other products share (`pages.example.org` beside `other.example.org`),
 *   any of their pages can, which is the shape of the sibling-subdomain advisory 0.11.0 fixed. Choose a parent that is
 *   the whole site: `<app>.localhost`, or a registrable domain only the app serves.
 */
export function refuseCrossSiteAcceptingForms(request: Request, options?: AcceptingFormsOptions): Response | null {
    if (options === undefined) return refuse(request, JSON_OR_FORM)
    const problem = parentDomainProblem(options.siblingsOf)
    if (problem !== null) {
        throw new Error(`refuseCrossSiteAcceptingForms: siblingsOf ${JSON.stringify(options.siblingsOf)} ${problem}`)
    }
    return refuse(request, JSON_OR_FORM, options.siblingsOf)
}

/** What a simulated-only form route lets through besides its own origin (`refuseCrossSiteAcceptingForms`). */
export interface AcceptingFormsOptions {
    /**
     * The parent domain whose hosts, exactly one label under it, may post a same-site form navigation to the route:
     * `'pages.localhost'` for `<name>.pages.localhost`. At least two labels. A literal (the conformance suite's
     * `authz-mutations` check reads it), never a value from the request.
     */
    siblingsOf: string
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Why `domain` cannot be a parent of sibling hosts, or null when it can: a lowercase domain name of letters, digits and
 * hyphens, at most 253 characters, no wildcard, no leading or trailing dot, a last label with a letter in it (not an IP
 * address), and more than one label: browsers treat a single label, `localhost` included, as a public suffix, so its
 * hosts are each a site of their own and a post between them is cross-site. A public suffix of more labels (`co.uk`,
 * `github.io`) is not recognised, since SSSB ships no copy of the public suffix list; under one, siblings are again
 * cross-site, so the option lets nothing through there and fails closed.
 */
export function parentDomainProblem(domain: unknown): string | null {
    if (typeof domain !== 'string' || domain === '') return 'is not a domain name'
    if (domain.includes('*')) return 'is a wildcard: name the parent domain itself'
    if (domain.length > 253) return 'is longer than a domain name may be'
    const labels = domain.split('.')
    if (!labels.every((label) => LABEL.test(label))) {
        return 'is not a lowercase domain name of letters, digits and hyphens, with no leading or trailing dot'
    }
    if (!/[a-z]/.test(labels[labels.length - 1] ?? '')) return 'is an IP address, not a domain name'
    if (labels.length === 1) {
        return (
            'is a single label, which browsers treat as a public suffix, so its hosts are not one site and a post ' +
            "between them is cross-site: name a domain below it, such as '<app>.localhost'"
        )
    }
    return null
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

function refuse(request: Request, body: BodyRule, siblingsOf?: string): Response | null {
    const method = request.method.toUpperCase()
    if (!MUTATING.has(method)) return null
    const site = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
    const sibling = site === 'same-site' && siblingsOf !== undefined && isSiblingNavigation(request, siblingsOf)
    if (site !== undefined && site !== 'same-origin' && site !== 'none' && !sibling) {
        return Response.json({ error: 'cross-site' }, { status: 403 })
    }
    if (method !== 'DELETE' && !body.types.has(mediaType(request.headers.get('content-type')))) {
        return Response.json({ error: body.error }, { status: 415 })
    }
    return null
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** A same-site request that is a form navigation from a host one label under `parent` (`refuseCrossSiteAcceptingForms`). */
function isSiblingNavigation(request: Request, parent: string): boolean {
    if (request.headers.get('sec-fetch-mode')?.trim().toLowerCase() !== 'navigate') return false
    const own = ownSchemeAndPort(request)
    if (own === null || !servedAsSibling(request, parent)) return false
    const origin = request.headers.get('origin')
    if (origin === null) return false
    if (origin.trim() !== 'null' && !isSiblingUrl(origin, parent, own, true)) return false
    const referer = request.headers.get('referer')
    return referer === null || isSiblingUrl(referer, parent, own, false)
}

/**
 * Whether the route was reached on a host exactly one label under `parent` (`addressedHost`: the `Host` the browser
 * addressed, or behind `SssbApp` the forwarded host its function wrote; never `PUBLIC_ORIGIN`). A route written for
 * `pages.localhost` that is served on another domain (a hosted build) then takes no sibling's post.
 */
function servedAsSibling(request: Request, parent: string): boolean {
    const host = addressedHost(request)
    return host !== null && isOneLabelUnder(host, parent)
}

function isOneLabelUnder(host: string, parent: string): boolean {
    return host.endsWith(`.${parent}`) && LABEL.test(host.slice(0, -(parent.length + 1)))
}

/** The app's own scheme and port (`http:3100`, `https:443`), from `publicOrigin`; null when it cannot say. */
function ownSchemeAndPort(request: Request): string | null {
    try {
        return schemeAndPort(new URL(publicOrigin(request)))
    } catch {
        return null
    }
}

function schemeAndPort(url: URL): string {
    return `${url.protocol}${url.port || (url.protocol === 'https:' ? '443' : '80')}`
}

/**
 * Whether `value` is a URL on a host exactly one label under `parent`, over `http` or `https`, on the app's own scheme
 * and port (`own`), with no user info; an `Origin` (`bare`) also with nothing after its port.
 */
function isSiblingUrl(value: string, parent: string, own: string, bare: boolean): boolean {
    let url: URL
    try {
        url = new URL(value.trim())
    } catch {
        return false
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (url.username !== '' || url.password !== '') return false
    if (bare && url.origin !== value.trim()) return false
    if (schemeAndPort(url) !== own) return false
    return isOneLabelUnder(url.hostname, parent)
}

/**
 * The media type of a `Content-Type`, lowercased, without its parameters (`; charset=utf-8`, `; boundary=…`), or `''`
 * when there is none. Compared whole, so `application/json-seq` is not `application/json`.
 */
function mediaType(header: string | null): string {
    if (header === null) return ''
    const [type = ''] = header.split(';', 1)
    return type.trim().toLowerCase()
}
