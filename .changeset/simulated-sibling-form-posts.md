---
'@sssb/kit': minor
---

### A simulated-only form route may take a sibling host's same-site form post: `siblingsOf`

**Kind.** seam

**Action.** optional

**What changed.** `refuseCrossSiteAcceptingForms` (`@sssb/kit/server-lib/cross-site`) takes one option,
`{ siblingsOf: '<parent domain>' }`. With it, a same-site POST passes when it is a form navigation
(`Sec-Fetch-Mode: navigate`) to a route addressed on a host exactly one label under the parent, its `Origin` is `null`
or such a host on the app's own scheme and port, and its `Referer`, if any, is one label under the parent too. Every
other same-site post, and every cross-site one, is still a 403. The parent has at least two labels: a single label,
`localhost` included, is a public suffix to browsers, so its hosts are cross-site to each other. The conformance
suite's `authz-mutations` check accepts the option only as a string literal parent domain, and only where it accepts
the guard: right after the simulated-mode 404. New beside it: `parentDomainProblem` (what a parent may be), and
`addressedHost` in `@sssb/kit/adapters/edge-headers` (the host a request was addressed to: `Host`, or behind `SssbApp`
the forwarded host, never `PUBLIC_ORIGIN`).

**To adopt.** Serve the hosts as `<name>.<app>.localhost` in dev and e2e (`list.pages.localhost`), not
`<name>.localhost`. In the simulated-only route a sibling posts to, right after the simulated-mode 404, write
`const refused = refuseCrossSiteAcceptingForms(request, { siblingsOf: 'pages.localhost' })`, then
`if (refused) return refused`, with your parent domain as a literal. A post with `Origin: null` names no host, so any
page of the parent's site can send one: another local program serving hosts under `pages.localhost`, or, under a
subdomain other products share, their pages. Choose a parent that is the whole site.

**Now deletable.** A stand-in route that answers a sibling host's form post without SSSB's guard, or an opt-out of
`authz-mutations` taken for one.
