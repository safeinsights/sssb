---
'@sssb/kit': minor
---

### A simulated-only form route may take a sibling host's same-site form post: `siblingsOf`

**Kind.** seam

**Action.** optional

**What changed.** `refuseCrossSiteAcceptingForms` (`@sssb/kit/server-lib/cross-site`) takes one option,
`{ siblingsOf: '<parent domain>' }`. With it, a same-site POST passes when it is a form navigation
(`Sec-Fetch-Mode: navigate`), its `Origin` is `null` or a host exactly one label under the parent on the app's own
scheme and port, and its `Referer`, if any, is also one label under the parent. Every other same-site post, and every
cross-site one, is still a 403. The conformance suite's `authz-mutations` check accepts the option only as a string
literal parent domain, and only where it accepts the guard: right after the simulated-mode 404. `parentDomainProblem`
is new beside it.

**To adopt.** In a simulated-only route that serves hosts under one parent domain and takes a form posted from a
sibling host, write `const refused = refuseCrossSiteAcceptingForms(request, { siblingsOf: 'localhost' })`, then
`if (refused) return refused`, right after the simulated-mode 404. Use your parent domain as a literal. Choose a parent
that is the whole site (`localhost`, or a registrable domain only your app serves): a post with `Origin: null` names no
host, so under a subdomain that other products share, their pages could post too.

**Now deletable.** A stand-in route that answers a sibling host's form post without SSSB's guard, or an opt-out of
`authz-mutations` taken for one.
