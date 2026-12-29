# A full `pg` pool that has stopped refuses a caller after 18 seconds

2026-12-28 · `fix/pg-pool-wait-and-tenant-facts` · safeinsights/sssb#1330, safeinsights/sssb#1331

## What was seen

On real Postgres, with the pool as it was (five connections, no limit on the wait): five transactions each held a
connection and asked for a second, and a sixth query asked for one. After 35 seconds none of the six had settled, and
nothing was logged. This is what a `withTenant` inside a `withTenant` does when five of them meet; the app guide forbids
it, and the simulated database throws on it.

## The decision

A caller that has waited `POOL_WAIT_MS`, 18 seconds, in which no connection of the pool was taken or given back, is
refused with `DatabaseUnavailableError` (`packages/kit/src/adapters/real/pool-wait.ts`). A line in the server's log names
the likely cause.

- **A stopped pool, not a long wait.** pg-pool serves its queue in order, so while connections change hands everyone in
  it is served in time, a nested caller included. The first version refused whoever had waited 18 seconds; the branch's
  review showed what that breaks: a job's build, which has no 30-second limit and shares this code, starting thirty
  pieces of five seconds' work at once. It finished before, and would have failed. The cost: in a pool that is busy but
  moving, a request can still wait past the server's own limit and be cut off there, as it was.
- **18 seconds, fixed.** It is what a Data API call waits for a resuming cluster (`RESUME_BUDGET_MS`), and leaves 12 of a
  server function's default 30. It does not follow `params.server.timeoutSeconds`: CloudFront waits 30 seconds for an
  answer whatever that says. A request that had already spent more than 12 seconds when it began to wait is still cut off
  by the server's limit first. A transaction that holds its connection for more than 18 seconds, with the four others
  held as long, now refuses whoever waits behind it.
- **Not pg-pool's `connectionTimeoutMillis`.** That option limits the making of a connection too, and `pg`'s client reads
  the same option for its own handshake. A first connection to a cluster paused for over a day can take 30 seconds or
  more, and callers with no 30-second limit (a job's build, a server with a raised limit) are served after it today. So
  the limit is SSSB's own timer, and refuses nobody while the pool is making a connection. How many are in use comes from
  pg-pool's `acquire` and `release` events, and how many are being made from what its own counts leave over.
- **The cost of that:** the wait is counted from the end of a slow handshake, so it can pass 30 seconds in all, and a
  handshake that never ends is not cut short here. Both are as they were.
- **The reason is `timed-out`**, not a new member of a published union, and not `throttled`. The personal-data runs give
  a claim's attempt back for every reason but `timed-out`, since that one may be the request's own doing. So may this
  one: an app's `erase` hook that nests would otherwise be tried on every tick, never counted, and never reported as
  stuck.
- **No entry in `log-terms`.** The transport's other warnings (a connection that ended, one released with its transaction
  open) have none.
- **A refused caller keeps its place in pg-pool's queue**, which has no way to give one up. The connection it is given
  there goes back at once.
- **After a refusal of a write of theirs, the people directory and the sign-in recorder write nothing for 30 seconds in that process**, as
  after any other answer that the database is unavailable, where on `pg` they waited before.

## What a refusal does to a pool full of nested work

The refused inner call fails its outer transaction, which rolls back and frees its connection. The next in the queue
takes it, and the pool moves again. So where the inner calls were made at different times, the first refusal lets the
others finish; where they were made in the same instant, all are refused, or nearly. The contract test shows both.

`useKitFetch` asks a read again after the 503's 5 seconds, for up to 70 seconds in all. Requests refused together come
back together, and can fill the pool again: about 18 seconds of waiting in every 23, for at most three full rounds, and
then the person sees the failure. Between rounds, and at each refusal, everything else in the queue is served. The server
is slow while that lasts, where before it was stopped until it was restarted. A write is not asked again,
unless its caller marked it repeatable.

## The other users of the pool

- **The scheduled tick** shares the server's pool, and already stops at a `DatabaseUnavailableError` and answers 503, so a
  full pool ends the tick there, with nothing counted as failed.
- **The migrator** has a pool of its own and runs on one connection, so it never waits for a second. Its first connection
  has no limit, as before.
- **The contract runner** and SSSB's contract tests use the same `createRealDb`: a test that fills its pool for 18 seconds
  with nothing given back now fails with the error in place of its own timeout. The Data API emulator has a `pg` pool of its own, with no limit.

## `getTransactionStatus`

The check that closes a connection released with its transaction open asks `pg` for the transaction's status, and passes
every connection when `pg` has no such method. The pool now looks for it on `pg`'s client as it is made, and warns when it
is missing. It does not refuse to start: the method guards against a mistake, and a server without it works.

## The tenant's noted fact (safeinsights/sssb#1331)

`tenantIdForSlug` now notes that a slug names no tenant, as `orgIdForSlug` does for a team, so `authorize` no longer
accepts an org id it read under that slug.

- **Kept as null, not dropped**, so the refusal of a team's id that was read is not logged as a tenant that never was,
  which would send a reader looking for a query of the app's own.
- **Only for a slug already noted.** A slug can come from a request (a device login names its tenant), and the notes would
  otherwise grow with whatever is sent.
- **Who is refused now:** a session whose tenant's slug names no row, by an org id, and nobody else. `sessionOrgOf` already
  answered null there. A route that authorizes on `user.orgSlug` is not affected: the slug is not a noted fact. The next
  read that finds the tenant notes it again.
- **Not done:** a tenant read under a new slug does not drop its old one, as a team's does. The kit reads a tenant by the
  session's slug on each request, which finds the old one gone.

## What holds it

`packages/kit/src/adapters/real/pool-wait.contract.test.ts` on real Postgres, `pool-wait.test.ts` beside it on a clock of its
own, `server-pool.contract.test.ts` for two copies over one pool, and the cases in `session-scope.test.ts`,
`org-by-slugs.test.ts` and `authorize.test.ts`. Four drills: `pg-pool-wait-limited`, `pg-pool-wait-spares-a-handshake`,
`pg-pool-wait-spares-a-moving-queue` and `session-org-tenant-gone`.
