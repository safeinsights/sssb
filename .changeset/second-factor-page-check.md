---
'@sssb/kit': minor
---

### A new conformance check holds the security page where a pending person can reach it

**Kind.** seam

**Action.** required

**What changed.** The conformance suite gains `second-factor-page`. It fails unless a page serves `/[locale]/security`
(route groups dropped), that page reads `auth.pendingSecondFactor` and neither `auth.requireUser` nor
`auth.requireRole`, and no layout or template above it turns away a person who is not a user, with `redirect`,
`permanentRedirect`, `unauthorized`, `forbidden`, `auth.requireUser` or `auth.requireRole`. App modules those layouts
import are read too; under one that also wraps the sign-in page, a module counts only when it both reads the session
and calls one of those
`next/navigation` functions. It holds whether or not `params.auth.secondFactor` is set. The page rules now let a page call
`auth.pendingSecondFactor()`, and the authorization scan no longer counts `authorize` over a call that names it, or
that reads SSSB's `auth` by a key not written out.

**To adopt.** Move your security page out of `(protected)`, to `src/app/[locale]/(account)/security/` (the release's
scaffold change shows it), or, for an app with no security page that will never require a second factor, opt out by
name with the reason: `optOut: { 'second-factor-page': '<why>' }` in `src/sssb.conformance.test.ts`.
