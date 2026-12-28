---
'@sssb/kit': patch
---

### A Simulator reset or restore no longer loses a record to what the server remembered

**Kind.** none

**Action.** none

**What changed.** In simulated mode, a session resolved just before a reset or a restore writes no sighting and no sign-in row into the world that follows. After a reset both writes used to fail on a foreign key, and the person's sighting was held back for five minutes. A refused personal API token and a refused org binding are audited again once a snapshot is restored, and a token the team's member list still names is judged again.
