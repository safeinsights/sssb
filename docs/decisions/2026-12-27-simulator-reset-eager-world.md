# A Simulator reset rebuilds the world before it answers, and holds the requests around it

2026-12-27 · `fix/simulator-reset-races` · safeinsights/sssb#1224, safeinsights/sssb#1225

A Simulator reset, a snapshot's save and its restore closed the simulated world's database and left the next database
touch to open it again. Two failures came of it in an adopter's CI. The rebuild (pglite's `initdb`, the migrations, the
seed) blocked the server's main thread on whatever request came first, and a keep-alive socket whose timer ran out in
that block was destroyed with a request unread (`ECONNRESET`, #1224). A request that straddled a reset ran its query
on a world not yet migrated, because `getDb()` did not wait (`42P01`, #1225).

- **The world's one connection is the gate.** pglite has one connection, behind a lock in the kit's dialect
  (`packages/kit/src/adapters/fake/pglite-dialect.ts`). The lock is now the dialect's, not each driver's. The dialect
  takes a function that answers the pglite to use, asked while the connection is held, and `exclusive(work)` holds the
  connection for work of its own. `rewriteFakeWorld` (`packages/kit/src/adapters/fake/db.ts`) runs a rewrite there. It
  waits for the running query or transaction, closes the world, rewrites the files, and opens, migrates and seeds the
  new world before it releases. A wait flag beside a lazy open would have needed its own drain for in-flight
  transactions; the lock already is one.
- **One handle for every caller.** `getDb()` and `withTenant` hand out one Kysely for the life of the process. Its
  dialect asks for the current world's pglite, once that world is ready, each time it takes the connection. A handle a
  route took before the reset therefore runs its queries on the new world. Before, it held the old world's closed
  client. Each world keeps a Kysely of its own to migrate and seed itself, so the rebuild never waits on the lock it
  runs under.
- **A request that began on the old world sees the new one.** This was the manager's recommendation, and the issue's
  open question. The other choice, an error saying the world was reset, would fail requests a person who just reset
  the world expects to work. The cost: a row read before the reset may be gone when the request writes, and that write
  fails as it would after anyone deleted the row. `mintServiceToken` (`packages/kit/src/adapters/fake/service-auth.ts`)
  looks its org up again, by its slugs, in the transaction that writes the key row, since a reset gives the world new
  ids. It also creates the key directory again after generating the pair, and writes both files with no wait between,
  since the reset wipes `.data/auth`. A test found that second window.
- **Save rebuilds eagerly too.** It closes the world as reset and restore do, so the same block would fall on the
  request after it. Reopening a world that is already migrated costs about 90 ms on the fixture's world, measured
  locally: about 50 ms to open, and about 45 ms for the migrations' check and the seed's.
- **What a closed world's handle does.** `closeFakeDb()`, which tests call to leave their world, now retires the shared
  handle. A query on a handle taken before it is refused, and `getDb()` hands out a new one. Otherwise a test left
  running after its file would open the next file's world, or the working directory's `.data`, and write there.
- **`ready()` inside a `withTenant` does not wait for a rewrite.** The rewrite waits for that transaction, so each
  would wait for the other. A transaction begun on `getDb()` is not marked, so a `ready()` inside one still waits; code
  inside a transaction uses its `trx`.
- **Hot reload keeps the first handle.** Under `next dev` the shared handle outlives an edit to the dialect or the
  world-budget module, and keeps the module it was built from. Only a maintainer editing the kit meets it, so it was
  left as it is.
- **Files are still not held.** A request writing another live directory (a page-view beacon, a sent email) while a
  reset wipes it may land in either world or be lost. Holding those would mean a gate in every fake adapter, for a
  dev-tool hazard nobody has reported. `simulator-admin.ts`'s module comment says so.
- **The template for the server's world was left out, and filed.** Loading a dump of a fresh `initdb` (the test
  template of safeinsights/sssb#1111) in place of running `initdb` would shorten the block: measured on the fixture's
  world, `initdb` took 670-890 ms and the template's load 270-300 ms, then migrations about 200 ms and the seed about
  10 ms. A dev server has no template, though. It would have to dump its first fresh world (40 MB held in the process)
  or pay an extra `initdb` to make one. The block now falls inside the reset's own request, where no idle socket waits on it, so
  the template is a speed-up and not a fix. It is safeinsights/sssb#1240.
- **Measured** locally on macOS, on the starter's production build with the server's keep-alive cut to 2 s
  (`KEEP_ALIVE_TIMEOUT=2000`), every run with no `connection: close`:
    - The starter's reset test in `apps/starter/tests/e2e/simulator.spec.ts`, repeated 10 times, passed 10 of 10 with
      the fix. It also passed 10 of 10 without it: on this machine its sequence sends no request on the idle socket
      during the block, so it does not reproduce the adopter's failure.
    - A sharper probe, never committed, followed a reset with 1.5 s idle on `page.request`'s socket, a database touch on
      a second socket, and a read on the first 100 ms later. Without the fix, the touch and the read took 1.0-2.3 s,
      the block falling on them. With it, they took about 105 ms, the 100 ms wait included. The read answered 200 in
      all 20 runs, with the fix and without: the reset itself did not reproduce locally.
    - The reset route took 554-1,097 ms, median 651, over 100 resets, against 3-245 ms when it left the rebuild to the
      next request. Save took 200-539 ms (median 308), restore 250-549 ms (median 302). Playwright's request timeout
      is 30 s by default, so the open question in #1224 (a client timing out on the reset itself) stays far off. CI's
      runners were not measured.
- **Drilled.** `simulated-world-rewrite-lock` (`scripts/drills/list.mjs`) takes the lock out of `exclusive`, and
  `packages/kit/src/adapters/fake/world-rewrite.test.ts` fails.
