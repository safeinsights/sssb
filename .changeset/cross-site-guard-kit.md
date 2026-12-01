---
'@sssb/kit': minor
---

### Cookie-authenticated mutations refuse cross-site and non-JSON requests

**Kind.** seam

**Action.** required

**What changed.** Security fix (GHSA-v68v-v74w-f9cr). A page on another origin of the same site, such as a sibling
subdomain, could make a signed-in person's browser send a `text/plain` POST, with no CORS preflight, that ran as them.
The new `refuseCrossSite(request)` (`@sssb/kit/server-lib/cross-site`) answers 403 `{ error: 'cross-site' }` to a POST,
PUT, PATCH or DELETE whose `Sec-Fetch-Site` is present and is neither `same-origin` nor `none`. It answers 415
`{ error: 'json-only' }` to a POST, PUT or PATCH that is not `application/json`, a body-less one included. The
conformance suite's `authz-mutations` check now fails a mutating route handler that reaches neither the guard nor a
`withPortErrors` whose own body calls it and returns its refusal, whatever its authorization exemption. Routes under
`webhooks/` that are a signature wrapper's result and routes under `service/` wrapped in `withServiceCaller` are spared,
as are the simulated `simulator/` and `storage-upload` routes that open with the simulated-mode 404. The Simulator's
own handler (`@sssb/kit/server-lib/simulator-api`) now runs the guard.

**To adopt.** In `src/app/api/respond.ts`, give `withPortErrors` the request and run the guard first:

```ts
import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'

export async function withPortErrors(request: Request, fn: () => Promise<Response>): Promise<Response> {
    const refused = refuseCrossSite(request)
    if (refused) return refused
    try {
        return await fn()
    } catch (error) {
        // ... your existing mappings
    }
}
```

Then pass each route's request: `return withPortErrors(request, async () => …)`, in GET handlers too (add a
`request: Request` parameter where a handler has none). A webhook or service wrapper of your own that called
`withPortErrors` keeps a copy of the mapping without the guard, since its callers send no cookie and may post a form.
Send `content-type: application/json` on every mutating `fetch` your pages make, body-less POSTs included. Run your
unit tests: a test that posts a bare string or no content type to a mutating route now gets 415. `sssb guide` brings
the new Authorization rule.

**Now deletable.** A `refuseNonJson(request)` helper and its calls at the top of individual routes: the guard in
`withPortErrors` covers every mutation.
