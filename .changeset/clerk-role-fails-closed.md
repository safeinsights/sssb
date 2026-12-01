---
'@sssb/kit': minor
---

### A Clerk membership with no known role, or no membership at all, now has no standing

**Kind.** operator

**Action.** required

**What changed.** The real auth adapter used to read a Clerk membership whose `publicMetadata.role` is missing or names
no SSSB role (`Restricted`, `viewer`, a role your app has since dropped) as `guest`, which has standing and may create
Jobs. It now reads it as `none`, to which SSSB's rules grant nothing org-scoped, in the session, the org switcher, the
member list, pending invitations and `getMember` (the standing behind a credential other than a session) alike. A
signed-in account with no membership at all is `none` too (it was `guest`), with `orgSlug` `''` as before. The ability
layer no longer reads an empty org id as an org: `sameOrg`, for SSSB's rules and for the ones your app registers, is
false when the actor's active org or the subject's org is `''`, so `canInActiveOrg` and an `authorize` anchored to an
empty `orgSlug` refuse. Your app's rules are shown such a person, and your machine rules a machine bound to `''`, as
active in no org, as they already were for `none`.
The scheduled digest is no longer addressed to a member without standing. The fake auth adapter now signs in a person
with no membership the same way (the role `none` in org `''`) instead of throwing.

**To adopt.** Before you deploy this release, check that every membership in your Clerk instance carries one of SSSB's
roles (`admin`, `staff`, `member`, `guest`, `restricted`) in the membership's `publicMetadata.role`, not the user's.
Every admin's is set by hand, since SSSB never grants `admin`, and a member added through Clerk's dashboard or UI has
none: any such member loses access to their team until you set it. SSSB's invitations write the invited role on the
invitation, and Clerk is expected to carry it to the membership; after deploying, check your team's member list shows
the roles you expect. A rule of your own that grants from your own data (on `actor.userId`) still grants such a person.
