---
'@sssb/kit': patch
---

### One endpoint's webhook backlog no longer holds up its tenant's other endpoints

**Kind.** none

**Action.** none

**What changed.** The scheduled tick starts at most 100 webhook deliveries, and took a tenant's oldest first, whichever
endpoint they were for. So after one team queued 2,000 events, an event for another team of the tenant waited until the
backlog was nearly gone. The tick now takes a tenant's endpoints in turn, one delivery from each before a second from
any. A slow endpoint of a team no longer holds up the team's other endpoints either. Of one endpoint's deliveries the
oldest due are still the ones a tick picks from, in no fixed order among them, tenants still take turns with each other, and the retries' delays are as they were.
