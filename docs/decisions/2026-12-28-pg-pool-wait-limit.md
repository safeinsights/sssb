# A full `pg` pool refuses a caller after 18 seconds

2026-12-28 · `fix/pg-pool-wait-and-tenant-facts` · safeinsights/sssb#1330, safeinsights/sssb#1331

## What was seen

On real Postgres, with the pool as it was (five connections, no limit on the wait): five transactions each held a
connection and asked for a second, and a sixth query asked for one. After 35 seconds none of the six had settled, and
nothing was logged. This is what a `withTenant` inside a `withTenant` does when five of them meet; the app guide forbids
it, and the simulated database throws on it.

## The decision

A caller that has waited `POOL_WAIT_MS`, 18 seconds, with every connection of the pool in use is refused with
`DatabaseUnavailableError` (`packages/kit/src/adapters/real/pool-wait.ts`). A line in the server's log names the likely
cause.

- **18 seconds, fixed.** It is what a Data API call waits for a resuming cluster (`RESUME_BUDGET_MS`), and leaves 12 of a
  server function's default 30. It does not follow `params.server.timeoutSeconds`: CloudFront waits 30 seconds for an
  answer whatever that says. A request that had already spent more than 12 seconds when it began to wait is still cut off
  by the server's limit first.
- **Not pg-pool's `connectionTimeoutMillis`.** That option limits the making of a connection too, and `pg`'s client reads
  the same option for its own handshake. A first connection to a cluster paused for over a day can take 30 seconds or
  more, and callers with no 30-second limit (the migrator, a job's build, a server with a raised limit) are served after
  it today. So the limit is SSSB's own timer, and it does not run while the pool is making a connection: whoever waits
  for one, or behind one, waits as before. The count of connections in use comes from pg-pool's `acquire` and `release`
  events, since its `totalCount` includes the ones being made.
- **The cost of that:** a wait behind a slow handshake is counted from the handshake's end, so it can pass 30 seconds in
  all, and a handshake that never ends is not cut short here. Both are as they were.
- **The reason is `throttled`**, whose meaning is already "refused for load". The call never reached the database, so
  the personal-data runs may give a claim's attempt back, which they do for every reason but `timed-out`. A reason of its
  own would be a new member of a published union, for no caller that would act on it.
- **No entry in `log-terms`.** The transport's other warnings (a connection that ended, one released with its transaction
  open) have none.
- **A refused caller keeps its place in pg-pool's queue**, which has no way to give one up. The connection it is given
  there goes back at once.

## What a refusal does to a pool full of nested work

The refused inner call fails its outer transaction, which rolls back and frees its connection. The next in the queue
takes it. So where the inner calls were made at different times, the first refusal lets the others finish; where they were
made together, all are refused together. The contract test shows both.

`useKitFetch` asks a read again after the 503's 5 seconds, for up to 70 seconds in all. Requests refused together come
back together, and can fill the pool again: about 18 seconds of waiting in every 23, for at most three full rounds, and
then the person sees the failure. Between rounds, and at each refusal, everything else in the queue is served. The server
is slow while that lasts, where before it was stopped until it was restarted. A write is not asked again.

## The other users of the pool

- **The scheduled tick** shares the server's pool, and already stops at a `DatabaseUnavailableError` and answers 503, so a
  full pool ends the tick there, with nothing counted as failed.
- **The migrator** has a pool of its own and runs on one connection, so it never waits for a second. Its first connection
  has no limit, as before.
- **The contract runner** and SSSB's contract tests use the same `createRealDb`: a test that fills its pool for 18 seconds
  now fails with the error in place of its own timeout. The Data API emulator has a `pg` pool of its own, with no limit.

## `getTransactionStatus`

The check that closes a connection released with its transaction open asks `pg` for the transaction's status, and passes
every connection when `pg` has no such method. The pool now looks for it on `pg`'s client as it is made, and warns when it
is missing. It does not refuse to start: the method guards against a mistake, and a server without it works.

## The tenant's noted fact (safeinsights/sssb#1331)

`tenantIdForSlug` now notes that a slug names no tenant, as `orgIdForSlug` does for a team, so `authorize` no longer
accepts an org id it read under that slug.

- **Kept as null, not dropped**, so the refusal is not logged as a tenant that was never read, which would send a reader
  looking for a query of the app's own.
- **Only for a slug already noted.** A slug can come from a request (a device login names its tenant), and the notes would
  otherwise grow with whatever is sent.
- **Who is refused now:** a session whose tenant's slug names no row, by an org id, and nobody else. `sessionOrgOf` already
  answered null there. A route that authorizes on `user.orgSlug` is not affected: the slug is not a noted fact. The next
  read that finds the tenant notes it again.
- **Not done:** a tenant read under a new slug does not drop its old one, as a team's does. The kit reads a tenant by the
  session's slug on each request, which finds the old one gone.

## What holds it

`packages/kit/src/adapters/real/pool-wait.contract.test.ts` on real Postgres, `pool-wait.test.ts` beside it on a clock of its
own, and the cases in `session-scope.test.ts`, `org-by-slugs.test.ts` and `authorize.test.ts`. Three drills:
`pg-pool-wait-limited`, `pg-pool-wait-spares-a-handshake` and `session-org-tenant-gone`.
