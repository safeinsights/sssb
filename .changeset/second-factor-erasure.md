---
'@sssb/kit': patch
---

### An erasure that deletes the account forgets its second factor

**Kind.** none

**Action.** none

**What changed.** In simulated mode, an erasure that deletes the account (`AUTH_ACCOUNT_ERASURE=delete`) now also drops the person's second factor from the fake identity provider: the authenticator's secret, the backup-code hashes and any lockout. An erasure that keeps the account leaves its factor, as the provider's account keeps it. The static demo's erasure, which always removes the person, drops theirs too. A Simulator snapshot neither saves nor restores the fake provider's second factors, as it does not its invitations or its erasure overlay: a restore leaves who has a factor, the steps their codes were taken at and any lockout as they are (only a world reset clears them), so an erased person's factor never comes back.
