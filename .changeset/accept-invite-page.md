---
'@sssb/kit': patch
---

### SSSB's accept-invitation page and the simulated accept route's helpers

**Kind.** seam

**Action.** optional

**What changed.**

- `@sssb/kit/server-lib/accept-invite-page` exports `AcceptInvitationPage`, the page an invitation's link lands on.
    - In simulated mode it shows the invitation with its team's current name, and posts the name to the app's accept
      route.
    - In real mode it shows the identity provider's ticket sign-up.
- `@sssb/kit/server-lib/accept-invite` exports `acceptInviteRequest` and `recordJoinAcceptances`. A simulated accept
  route reads its body with the first and records the clickwrap on join with the second.

**To adopt.**

- Render it from `src/app/[locale]/accept-invite/page.tsx`:
  `return <AcceptInvitationPage locale={locale} search={await searchParams} />`.
- Add a simulated accept route if your app has none, or keep yours (`src/app/api/auth/accept-invite/route.ts`): it
  opens with the simulated-mode 404 and calls `acceptInvite` from `@sssb/kit/adapters/fake/auth`, as the generated
  app's does.
- Pass `legal` to it, as to SSSB's other auth screens.

**Now deletable.** A hand-written accept page and its client glue that read the invitation, post the name and record
the tenant's agreements.
