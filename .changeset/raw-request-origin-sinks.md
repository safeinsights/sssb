---
'@sssb/eslint-plugin': minor
---

### `sssb/no-raw-request-origin` follows the request's URL to redirects

**Kind.** seam

**Action.** optional

**What changed.** Behind `SssbApp`, the request's own URL names the server's bind address, not the visitor's host.
The rule used to catch only the direct forms: the origin of `new URL(request.url)` or `request.nextUrl`,
`new URL(path, request.url)` outside the proxy, and `baseUrl: request.url`. It now follows the request's URL through
`const` aliases, clones, TypeScript's wrappers and strings made of it, and newly flags:

- in a route handler's file (a `route.*` under `src/app`), a redirect to the request's URL. This covers
  `Response.redirect(request.url)`, `NextResponse.redirect(u)` after `const u = request.nextUrl.clone();
u.pathname = '/x'` (Next's documented idiom) or after `const u = new URL(request.url)`, `redirect(...)`,
  `rewrite(...)`, `permanentRedirect(...)`, a string of the URL handed to any of them, and a `Location` header set to
  it;
- anywhere, the URL's `protocol` and `port` read, as its `origin`, `host` and `hostname` already were;
- anywhere, `new URL(path, base)` where `base` holds the request's URL or its string (`const base = request.url`);
- in a route handler's file, the request under any name as an exported handler's first parameter (`export function
POST(r)` or `export { handler as GET }`), and a `nextUrl` destructured from the request;
- a header that names the visitor, read from headers held under any name (`const h = await headers(); h.get('host')`,
  `const hdrs = request.headers; hdrs.get('x-forwarded-for')`).

No longer flagged:

- in the app's proxy, a URL built on the request's and used for anything but its origin or a `baseUrl` (a redirect
  through a helper, a ternary or a reassigned variable; a string of it), since Next keeps a proxy's same-origin
  redirect on the visitor's host;
- a URL whose host is written over before it is used (`u.host = new URL(publicOrigin(request)).host`);
- a local variable named like the request that is something else (`const request = await getRequest(id)`).

A string of the URL for the server's own use (a cache key, a rebuilt `Request`, a log line, a check) is not flagged,
nor a link that only carries it in its query (`'/sign-in?next=' + request.url`). Neither is a path or query of the
URL, nor the URL handed to a function of your own.

**To adopt.** Your lint fails on this release only where a route handler sends a visitor to the request's own URL, or
code reads its protocol or port or builds on its string. Build it on `publicOrigin(request)` from
`@sssb/kit/adapters/edge-headers` instead:
`NextResponse.redirect(new URL('/dash' + request.nextUrl.search, publicOrigin(request)))`.
