---
'@sssb/eslint-plugin': minor
---

### `sssb/no-raw-request-origin` follows the request's URL to redirects, clones and strings

**Kind.** seam

**Action.** optional

**What changed.** Behind `SssbApp`, the request's own URL names the server's bind address, not the visitor's host.
The rule used to catch only the direct forms: the origin of `new URL(request.url)` or `request.nextUrl`,
`new URL(path, request.url)` outside the proxy, and `baseUrl: request.url`. It now follows the URL through `const`
aliases and TypeScript's wrappers, and newly flags, outside the app's proxy:

- a redirect or rewrite of the request's URL: `Response.redirect(request.url)`, `NextResponse.redirect(u)` after
  `const u = request.nextUrl.clone(); u.pathname = '/x'` (Next's documented idiom) or after
  `const u = new URL(request.url)`, `redirect(request.nextUrl)`, `permanentRedirect(...)`;
- a string of the whole URL, anywhere but a `console.*` call: `String(u)`, `u.toString()`, `u.toJSON()`, `` `${u}` ``,
  `u + ''`, `u.href`;
- its `protocol` and `port`, as well as its `origin`, `host` and `hostname`;
- `new URL(path, base)` where `base` holds the request's URL or its string (`const base = request.url`);
- the request under any name in a route handler the file exports (`export function POST(r)`), and `new globalThis.URL(...)`;
- a header that names the visitor, read from headers held under any name: `const h = await headers(); h.get('host')`,
  `const hdrs = request.headers; hdrs.get('x-forwarded-for')`.

In the proxy, where Next relativizes a same-origin redirect, only a string of such a URL, its origin or a `baseUrl` of
it is flagged now. Its redirects pass however they are built: through a helper, a ternary, or a variable reassigned on
a branch, which the earlier rule flagged. Another object's `.url` or `.nextUrl` (a form field's, a router's) is never
the request's. A path or query of the request's URL, read or written, a log line, and a URL handed to a function of
your own are not flagged.

**To adopt.** Your lint fails on this release only where a route handler or a module in `src/` sends a visitor to, or
writes out, the request's own URL. Build it on `publicOrigin(request)` from `@sssb/kit/adapters/edge-headers` instead:
`NextResponse.redirect(new URL('/dash' + request.nextUrl.search, publicOrigin(request)))`.
