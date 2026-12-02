---
'@sssb/kit': minor
---

### A route a person calls with the session or a token of your own: `requirePersonCaller`

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/server-lib/person-caller` is new: `requirePersonCaller(request, verifier)` resolves a
route's caller from a personal API token in a header of your own when the request carries one, and from the session
when it does not, and returns `{ actor, tenantId, org, user }`. The conformance suite's `authz-mutations` check takes
its `actor` for the caller, so a route that a command-line tool calls with a token and a browser calls with the session
now has a shape that passes. A token that does not verify, or whose person is no longer a member, is a 401, never the
session. `orgIdentityForId` (`@sssb/kit/db/org-lookup`) is new beside `orgIdentityForSlug`.

**To adopt.** Register your token's kind as an `AppPersonCredentialKind` in `src/app-config/abilities.ts`. Write a
`PersonCredentialVerifier` in a module of its own: `{ header: 'x-acme-token', verify: async (token) => … }`, where
`verify` returns `{ userId, tenantId, orgId, credential: { kind, id } }` or null. In each such route, inside
`withPortErrors`, `const { actor, tenantId, org } = await requirePersonCaller(request, acmeTokens)`, then
`authorize(actor, action, subject)`. The verifier must be imported by name, or as a namespace import's member: one
written in the route fails the check. Revoke a person's tokens when they leave a tenant. A
token caller sends a JSON body on a POST, PUT or PATCH, since the cross-site guard runs for it too. A login trade (a
one-time code a signed-in person approved, turned into a token) takes an `authz-exemptions.mjs` entry with a `calls`
gate on the function that redeems the code. SSSB's app guide (Authorization) and `docs/adopting-reference.md` ("People
who call with a token of your own") have the rule.

**Now deletable.** A caller resolver of your own that reads a token header and the session, handed the request or
reading `headers()` inside itself, and a route split into a session half and a token half to get past the check.
