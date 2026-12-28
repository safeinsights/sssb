# The kit takes no `kysely` below 0.29.10

2026-12-28 · `fix/kysely-peer-floor` · safeinsights/sssb#1311

The kit's peer range for `kysely` was `^0.29.7`. Kysely 0.29.9 and below send a transaction's rollback at once, where
0.29.10 queues it behind the transaction's own queries and refuses those still waiting. So work that starts several
queries at once and fails for a reason that is no query's could have one of them sent after its rollback.

## What was seen

| Kysely  | Transport                          | The connected role                | The query left waiting                                    |
| ------- | ---------------------------------- | --------------------------------- | --------------------------------------------------------- |
| 0.29.9  | `pg`                               | held by row-level security        | ran after the rollback: no rows, read or write            |
| 0.29.9  | `pg`                               | with `BYPASSRLS`                  | ran after the rollback: every tenant's rows, a write kept |
| 0.29.9  | `pg`                               | a superuser                       | ran after the rollback: a write kept                      |
| 0.29.9  | the Data API, through the emulator | a superuser                       | sent with no transaction id: a write kept                 |
| 0.29.10 | both                               | each of the above it was run with | refused: "Transaction is already rolled back"             |

The first two rows are the issue's own run, the next two this change's contract test over a published 0.29.9, aliased in
for the run and never installed. On the Data API the driver clears the transaction's id before it sends the rollback, so what
comes after carries none. The transaction code of 0.29.7 and 0.29.8 was run with a stub client,
in the same order. Not run: Aurora, or the Data API with a role that row-level security holds.

A query's own error does not do this on `pg`: the later query is by then in the transaction the database has aborted.

## The decision

- **The floor is `^0.29.10`, a `minor` with a required action.** An app's lockfile keeps an older `kysely` through an
  upgrade of the kit, so the changeset gives the command, and the check of the connected role.
- **Whoever is below it hears of it from pnpm alone**: a warning that names no package, and an exit of 0 (pnpm 11.14 and 12.11,
  run on two small packages with these ranges). `sssb doctor` holds the app and the kit to one copy of each peer, and does not read its version:
  safeinsights/sssb#1321.
- **0.29.10 is not perfect.** When the COMMIT itself fails, a waiting query can still follow it, if the commit was asked for
  at one exact microtask (one of 30 tried with a stub client; 0.29.9 did it at nine, and after a commit that succeeded and
  a failure of the work alike). No later release exists to move to: safeinsights/sssb#1322.
- **No drill.** A drill takes a safeguard out of SSSB's own source, read through Vitest. This one is Kysely's.
- **No run of the contract tests at the floor.** The floor is the version SSSB locks, so there is nothing to run apart.

## What holds it

`packages/kit/src/adapters/real/late-query.contract.test.ts`: on both transports, failing at once and while the first query runs, the
waiting write is refused, its row is not there, and no Data API call carried it. Seen to fail on 0.29.9, all four cases.
`tests/tooling/peers-are-dev-dependencies.test.ts` fails a range that starts lower.
