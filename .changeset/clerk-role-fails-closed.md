---
'@sssb/kit': minor
---

### A Clerk membership with no known role, or no membership at all, now has no standing

**Kind.** operator

**Action.** required

**What changed.** The real auth adapter used to read a Clerk membership whose `publicMetadata.role` is missing or names
no SSSB role (`Restricted`, `viewer`, a role your app has since dropped) as `guest`, which has standing and may create
Jobs; it now reads it as `none`, which has no org-scoped ability, in the session, the org switcher and the member list
alike. A signed-in account with no membership at all is `none` too (it was `guest`), with `orgSlug` `''` as before. The
ability layer no longer reads an empty org id as an org: `sameOrg`, for SSSB's rules and for the ones your app
registers, is false when the actor's active org or the subject's org is `''`, so `canInActiveOrg` and an `authorize`
anchored to an empty `orgSlug` refuse. Your app's rules are shown such a person as active in no org, as they already
were for `none`. The fake auth adapter now signs in a person with no membership the same way (the role `none` in org
`''`) instead of throwing.

**To adopt.** Before you deploy this release, check that every membership in your Clerk instance carries one of SSSB's
roles (`admin`, `staff`, `member`, `guest`, `restricted`) in its `publicMetadata.role`. Clerk's own dashboard and a
member added through Clerk's UI set none: any such member loses access to their team until you set it. SSSB's own
invitations always write it.
