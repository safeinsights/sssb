---
'@sssb/kit': minor
---

### A simulated-only route may take a form: `refuseCrossSiteAcceptingForms`

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/server-lib/cross-site` exports `refuseCrossSiteAcceptingForms(request)`: the cross-site
guard with its 403 to another site unchanged, which lets a POST, PUT or PATCH through as a form
(`application/x-www-form-urlencoded`, `multipart/form-data`) as well as JSON. The conformance suite's `authz-mutations`
check accepts it as a mutation's guard only right after the handler's opening simulated-mode 404, and nowhere else.

**To adopt.** A simulated-only route that stands in for something a browser posts a form to (an edge gate's password
form), under `src/app/api/simulator/`, opens with
`if (!isSimulated) return new Response(null, { status: 404 })`, then
`const refused = refuseCrossSiteAcceptingForms(request)` and `if (refused) return refused`, then reads the form.

**Now deletable.** An opt-out of the `authz-mutations` check taken because a simulated route must accept a form post.
