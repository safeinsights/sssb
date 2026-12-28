# The sign-in row and the directory's sighting keep a transaction each

2026-12-27 · `fix/best-effort-writes` · safeinsights/sssb#1231

A session's first request in a team makes two best-effort writes, side by side: the `sign-in.succeeded` audit row and
the people directory's sighting. Each may hold the request for a second. An adopter's sandbox on the Data API, on
0.40.3, saw each run past that. Since then safeinsights/sssb#1230 cut what a describe costs.

## What they cost now

Counted on the contract suite's Data API emulator. "Chain" is the longest run of calls made one after another, which is
what the request waits for.

| A first sighting                                      | Cold calls | Cold chain | Warm calls | Warm chain |
| ----------------------------------------------------- | ---------: | ---------: | ---------: | ---------: |
| Two transactions, with the auth port's binding read   |         12 |          7 |          9 |          5 |
| One transaction, with the same read (tried, not kept) |          9 |          9 |          6 |          6 |
| Two transactions under a fixed org source             |         15 |          8 |         12 |          6 |

The writes themselves, under the provider's organizations, are a begin, a scope, an insert and a commit each. A server
that has just started adds a describe to each. The one-transaction row is a prototype that ran the two inserts, audit row
first, on one `withTenant`.

## Two transactions

- **One transaction saves calls, not time.** It drops a begin, a scope and a commit, but its two inserts run one after
  the other where they now run side by side. The request waits one call more, and two more on a new server, where each
  insert is described in turn. At the 32 ms and 45 ms a call took on that sandbox (safeinsights/sssb#1230), that is about 30 ms
  and 90 ms more. These times are worked from the counts, not measured.
- **It would also need a way back.** A failed directory write would roll the audit row back, and no saving may lose one.
  So the audit row would have to be retried alone after any failure, which is a second write path to keep right for a
  request that is no faster.
- **A savepoint between them** adds two calls to that chain, to make it and to release it, for the three saved.
- **The one-call read (safeinsights/sssb#1233) does not reach these**, which are writes.
- **A database function doing both inserts in one call** would shorten the chain. safeinsights/sssb#1233 builds one for a
  read (`2026-12-27-describing-tenant-read-spike.md`), read-only by design. One that writes, an audit row among it, would
  be a new function with proofs of its own. Not tried.

Two savings remain that keep both transactions, read from the source and not measured, filed as safeinsights/sssb#1256.
Under a fixed org source each write reads the tenant and then the team: sharing the answer between the writes would save
calls and no time, since they read side by side, but one joined read would take a call off the chain. And casting every
parameter of the two inserts would spare a new server their describes.

## The budget stays at a second

`WRITE_BUDGET_MS` is a ceiling: a write that takes 200 ms holds the request for 200 ms under any budget above that. A
shorter one would only let go of more writes. A sighting that runs over holds off every sighting in the process for 30
seconds. A write let go of is left to a server function that may be frozen once it has answered, which for the sign-in
delays an audit row. A longer budget would hold requests longer. The longest chain inside a write's second is 8 calls
(a fixed org source, on a new server), so it fits calls of up to 125 ms, against the 45 ms on that sandbox.

Whether servers still overrun with the cheaper describe is not known here: no AWS timing was taken. Before
safeinsights/sssb#1230 a first sighting was 26 calls on a new server, against 12 now.

## The test

`data-api-budget.contract.test.ts` now runs the two recorders themselves, not the two statements under them. It holds
the counts for both org sources, and checks that both rows are there and that neither recorder gave up. It starts the
two side by side itself, so `configured-auth.test.ts` holds the auth port to doing the same and to waiting for both.

## Addendum, 2026-12-28

Both savings left above are built (safeinsights/sssb#1256, `docs/decisions/2026-12-27-single-reads-in-one-call.md`).
