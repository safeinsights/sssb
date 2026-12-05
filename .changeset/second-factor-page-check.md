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

**To adopt.** Your CI fails this check on upgrade, whatever the setting, until the security page meets it:

1. Move the page out of `(protected)`, to `src/app/[locale]/(account)/security/page.tsx`, under a layout that turns
   nobody away (the starter's `(account)/layout.tsx` sets the locale and renders its children).
2. In the page, read `const user = await auth.getCurrentUser()`, then
   `const pending = user ? null : await auth.pendingSecondFactor?.()`, and send the person to sign in only when both
   are null. Never call `auth.requireUser()` or `auth.requireRole()` there.
3. Copy the rest from the starter's `src/app/[locale]/(account)/security/page.tsx` and its `security-glue.tsx` (the
   entry "A person who still needs a second factor can set one up, and is told so everywhere").

For an app with no security page that will never require a second factor, opt out by name with the reason instead:
`optOut: { 'second-factor-page': '<why>' }` in `src/sssb.conformance.test.ts`.
