---
'@sssb/kit': patch
---

### Migration 0027: an org's display time zone

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0027 adds `organizations.time_zone`, nullable text holding an IANA name's shape
(at most 64 characters), and grants `app_user` UPDATE on it, which the existing update policy keeps inside the request's
tenant. Every row starts without one, so nothing renders differently until an org admin sets it. The migration names
only the table it alters, so it runs the same before or after your own migrations.
