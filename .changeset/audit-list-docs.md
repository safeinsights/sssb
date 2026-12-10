---
'@sssb/kit': patch
---

### The app guide's rules for a team's audit list

**Kind.** none

**Action.** none

**What changed.** The app guide says how to show a team's activity with the audit list (safeinsights/sssb#473): the
route, page and screen, the detail hooks and how to prove them, who may read it and the fixed-org-source subject, that
any other surface reading `audit_events` leaves out a person's copy of their own data and authorizes on the list's
subject, and that `keysetPage`'s `orderBy` is required for a table with no `created_at`. Run `pnpm exec sssb guide` to
refresh your copy; if a screen of yours reads `audit_events` itself, check it against those two rules.
