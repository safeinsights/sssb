---
'@sssb/kit': patch
---

### An erasure deletes the notices of its own hold (migration 0024)

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0024 replaces `sssb_erase_person` so that an erasure deletes the notices other
people received while it was held (`personal-data.erasure-held` whose payload names the running request), instead of only
replacing the person's address in them: once the erasure runs they serve no purpose, and kept beside the request they
would tie its unlinked token to its pseudonym. Notices of another request (an earlier, cancelled erasure) keep their
address replaced, as before. The function's signature, guards and return keys are unchanged; the migration names only
the function, so it runs the same before or after your own migrations.
