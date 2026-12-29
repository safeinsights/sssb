---
'@sssb/kit': patch
---

### An erasure replay of thousands, and other long lists, work on the RDS Data API

**Kind.** none

**Action.** none

**What changed.** Some of SSSB's reads and writes failed on the RDS Data API once a list was long enough, since it bounds
every statement and every answer. `pg` and `pnpm dev` have no such bound; there, only the last of these changes what a
request is answered.

- **The replay after a database restore** erases again everyone the restore brought back. In a tenant with more than
  1,200 to 2,000 erasures to replay (fewer where people have many addresses), it stopped for good, and those people
  stayed. With several hundred it could already outlast the server's time limit on every tick, since it wrote each person it
  had matched with a call of its own. Now it reads and writes them many at a time. 5,000 erasures were replayed in five
  ticks in SSSB's tests, over an emulator of the Data API with no time limit.
- **After a restore, SSSB revokes every live personal API token** of a tenant where a revocation had been undone. From
  somewhere between 6,000 and 8,000 live tokens that failed, on every tick, and left every one of them live. They are now
  revoked in batches, in one transaction: all of them, or none. A token minted during those moments is revoked too.
- **Marking notifications read** by id failed from somewhere between 2,500 and 3,000 ids.
- **A delivery drain given no limit** (`maxDeliveries: Infinity`, not the default) reads a tenant's due deliveries in parts.
- **A request that names more than 10,000 notification ids** now gets a 400 (`invalid-payload`) and marks none, on every
  transport. SSSB's bell names at most the 20 it shows.

**If a deployment is stuck today,** it needs nothing but the upgrade, and no migration comes with this. The next
scheduled tick goes on from the erasures the replay had stored, which SSSB's tests show. Copies of people's data in that
tenant, which wait for the replay, are made again once it is done. The token revocation runs on the next tick too, so
people whose tokens should have been revoked at the restore will then have to mint again.

Erasing thousands of people again takes hours, not minutes. The replay only opens their erasures, and a tick then starts at
most 100 runs, of which each person takes two. So 5,000 people take from about four hours, at the default five minutes a
tick, to twice that (an estimate; a run that is slow makes it longer).
