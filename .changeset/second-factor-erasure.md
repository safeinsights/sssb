---
'@sssb/kit': patch
---

### An erasure that deletes the account forgets its second factor

**Kind.** none

**Action.** none

**What changed.** In simulated mode, an erasure that deletes the account (`AUTH_ACCOUNT_ERASURE=delete`) now also drops the person's second factor from the fake identity provider: the authenticator's secret, the backup-code hashes and any lockout. An erasure that keeps the account leaves its factor, as the provider's account keeps it. The static demo's erasure, which always removes the person, drops theirs too.
