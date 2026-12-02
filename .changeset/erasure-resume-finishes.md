---
'@sssb/kit': patch
---

### A simulated erasure that stopped part-way finishes on the next run

**Kind.** none

**Action.** none

**What changed.** In simulated mode, an erasure that deletes the account (`AUTH_ACCOUNT_ERASURE=delete`) and stopped after the fake identity provider had marked the account deleted now finishes on its next run: the person's invited record, their profile edits, the Simulator's state of them and their second factor are removed then, where before a retry found the account gone and left them.
