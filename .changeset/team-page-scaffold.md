---
'@sssb/create': patch
---

### The generated app has a team page, and accepts the invitations it sends

**Kind.** scaffold

**Action.** optional

**What changed.**

- The starter now has a team page at `/<locale>/org` (`src/app/[locale]/(protected)/org/`) and its routes under
  `src/app/api/org/`. Every member of a team sees its members and pending invitations. Its managers invite people,
  change roles, remove members, withdraw invitations and rename the team.
- An invitation's link lands on the starter's accept page, `/<locale>/accept-invite`
  (`src/app/[locale]/accept-invite/page.tsx`), which renders SSSB's. Its simulated accept route is
  `src/app/api/auth/accept-invite/route.ts`.
- The starter's header does not link the team page yet: open it by its URL, or link it from your navigation.

**To adopt.**

- Copy the starter's `src/app/[locale]/(protected)/org/` directory and its `src/app/api/org/` routes into your app.
- Unless your app already accepts invitations, copy `src/app/[locale]/accept-invite/page.tsx` and
  `src/app/api/auth/accept-invite/route.ts` too.
- Link the team page from your navigation.

**Now deletable.**

- A team page of your own that only lists members and invites.
- A hand-written accept-invitation page that resolves the invitation and posts the name.
