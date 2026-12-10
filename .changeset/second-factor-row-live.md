---
'@sssb/kit': patch
---

### The `auth-second-factor` row and the guide say what a live run against Clerk showed

**Kind.** operator

**Action.** optional

**What changed.** A required second factor has now run against a real Clerk instance, on an app's sandbox. The
cutover row `auth-second-factor` that `sssb doctor` reads now says it ran live, except for a phone-only person and
cancelling the step-up dialog. The guide no longer calls the security page's continue path unverified: Clerk counts a
code given there with no new sign-in. It also says that in real mode a pending session's `fetch` was seen to answer 401
`unauthorized`, not `second-factor-required`, so a client reads either 401 as a refusal.

**To adopt.** Run `pnpm exec sssb guide` to refresh your copy of the guide. When you work the row on your own Clerk
instance, the proof column of `docs/cutover-checklist.md` in SSSB's repository lists what that run covered and what is
left.

**Now deletable.** Nothing.
