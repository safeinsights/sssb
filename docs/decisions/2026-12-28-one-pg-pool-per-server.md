# One `pg` pool per server process, shared by the kit's copies

2026-12-28 · `fix/one-pg-pool` · safeinsights/sssb#1253

Next's bundler loads the kit once for pages and once for route handlers
(`docs/decisions/2026-12-27-process-wide-state.md`), and that change left each copy the database pool it opens. This one
measures what that costs under `DATABASE_TRANSPORT=pg`, and shares the pool.

## The proof

The starter, in real mode under `pg`, against the contract tests' embedded Postgres, with connections counted in
`pg_stat_activity` by an `application_name` in `DATABASE_URL`. Hermetic: Clerk's keys were made up, its session token was
signed with a key made for the run and verified against `CLERK_JWT_KEY`, and `CLERK_API_URL` named a stand-in on localhost
that answers one user. A fixed org source placed that user. Every request answered 200, the pages rendered in full, one
at a time and then 40 at once.

Connections open after each step:

| After                                       | `next build`, standalone: before | after | packaged (`sssb package-server`): after | `next dev`: before | after |
| ------------------------------------------- | -------------------------------- | ----- | --------------------------------------- | ------------------ | ----- |
| `/api/items`, twice                         | 1                                | 1     | 1                                       | 1                  | 1     |
| `/en/dashboard`, which reads two at once    | 3                                | 2     | 2                                       | 3                  | 2     |
| `/en/org`                                   | 4                                | 3     | 3                                       | 4                  | 3     |
| 40 requests at once, half of them pages     | 10                               | 5     | 5                                       | 9                  | 5     |
| a hot reload of the kit's `db.ts`, and both | -                                | -     | -                                       | 13                 | 5     |
| a second reload, and both                   | -                                | -     | -                                       | 17                 | 5     |

- **Two pools of five, as read from the code.** Before, the first page opened connections beside the API request's idle
  one; after, it takes that one, by its backend pid.
- **`next dev` opened one more pool per copy at each reload**, which nobody had looked for. The old ones close as their
  connections idle out (ten seconds).
- **`pg` is one module.** Both graphs load it by one external name (`pg-<hash>`), a link to the one `pg` in the standalone
  output and a directory of that name in the packaged bundle, so Node's module cache holds it once. (The bundle also holds
  `pg` under its plain name, which neither graph asks for.) Nothing here depends on it: a
  copy calls the pool's own methods, and asks no `instanceof`.

Counted before the last point of the decision below was added, which no request here meets. Not run: a Lambda, Aurora,
or TLS (`DATABASE_SSL_MODE=disable`).

## The decision

`createServerDb` (`packages/kit/src/adapters/real/db.ts`), which `createRealPorts` calls, keeps the raw `Pool` on the process
under `pg-pools:v1`. It is the one handle kept there.

- **Only the raw pool.** Each copy has its own Kysely and port over it, so its own error classes and its own timing
  wrapper. `createRealDb` still makes a pool for its caller alone: the contract tests and the migrator use it.
- **Two settings, two pools.** The key is the URL, the TLS mode and the root file's path. The URL holds the password; so
  do the pool's own options and the process's environment.
- **An ended pool cannot be met.** Each copy's Kysely is a handle, counted. Destroying one closes that handle, and the
  pool ends, and is forgotten, with the last. Kysely does not end the pool of an instance that never ran a query, so such a
  handle stays counted and the pool's connections idle out instead.
- **What the pool holds of the copy that made it is safe to share**: the two listeners, the `date` parser and the TLS
  options reach `pg`, `console` and values fixed when the pool was made. They stay where they are. Under `next dev` they
  are the first copy's until a restart, so an edit to them (SSSB's own work, not an app's) needs one.
- **A connection crosses between the copies as it crosses between two requests of one.** The role and the tenant are set
  for the transaction (`set_config(…, true)`), and a connection whose rollback failed is released to be closed, by
  Kysely's `release(true)` on the raw pool, not by a memory of its own.
- **A connection released with its transaction still open is now closed**, on every `pg` pool (the last
  addition). The branch's review found how that happens: work that throws another transaction's `AbortedTransactionError` or
  `CommittedTransactionError` (a `withTenant` inside a `withTenant`, a finished `trx` used again), which Kysely 0.29.10
  takes for this transaction's end, so it sends no rollback. The next query on that connection ran as `app_user` in the
  first one's tenant, and the next commit committed the work its caller had been told failed. It was so between two
  requests of one copy already; one pool would have carried it to the other. The release reads the transaction status
  `pg` keeps from Postgres's last answer, warns, and closes the connection, which rolls the work back.
  Two neighbours are left: a `query_timeout` in `DATABASE_URL` that gives up on `begin` (safeinsights/sssb#1301), and the
  Data API's own transactions (safeinsights/sssb#1304; settled the same day,
  `docs/decisions/2026-12-28-data-api-open-transaction.md`).
- **Any code in the process can reach the pool** through the registered symbol. It could already open one from
  `DATABASE_URL`.

Halving `max` was the other way to bound the connections. It would leave the second handshake, and give each copy half of
what one kind of request may use.

## What it costs

A server answering many requests at once has five connections where it had up to ten, so under a load of pages and API
requests together, some wait where they did not. `max` is SSSB's constant, not a setting. A Lambda serves one request at a time.

## What holds it

`packages/kit/src/adapters/real/server-pool.contract.test.ts`, on real Postgres, with `vi.resetModules()` standing in for the
second graph: one backend for both copies and five at most, different settings apart, one copy's close leaving the
other's working, the tenant scope over a connection the other copy just used, and a connection released with its
transaction open. Seen to fail with a pool per copy, with a session-wide scope, with the first close ending the pool, and
with an open transaction's connection kept. The production build's own count is this record's, not a
gate: it needs a real-mode build and a Postgres in one job.
