---
'@sssb/kit': minor
---

### A slot for your legal links on the sign-in and invitation screens

**Kind.** seam

**Action.** optional

**What changed.** `SignInScreen`, `AcceptInviteScreen`, `AcceptInviteShell` and the static demo's `DemoShell` take an
optional `legal` node, shown below the screen's card. Nothing renders without it. The content, any legal pages and any
footer stay your app's.

**To adopt.** Write a `'use client'` component of your own with your links or text, its copy and accessible names from
your catalog, and pass it as `legal={<LegalLinks />}` in every branch of your sign-in and accept-invite pages and to
`DemoShell` in your static demo.

**Now deletable.** A copy or wrapper of SSSB's sign-in or accept-invite screen made only to put legal links on it.
