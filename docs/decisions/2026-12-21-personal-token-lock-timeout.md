# A mint or approval waits ten seconds at most for the person's token lock, then answers late

2026-12-21 · `fix/personal-token-lock-timeout` · safeinsights/sssb#1143

Since safeinsights/sssb#1124, `revokePersonalTokensIn` holds the person's lock (`personalTokenLockKey`) on the app's
own transaction. Every mint, command-line approval and device-login approval of that person waits on it, and nothing
bounded the wait. A mint, a command-line approval and a device-login approval now take the lock through
`lockPersonForTokens` (`packages/kit/src/db/personal-token-lock.ts`). It sets the transaction's `lock_timeout` in the
statement that takes the lock, before the wait begins (`family.lockKey`'s `waitMs`). A wait past the bound fails with
SQLSTATE 55P03, and each path answers `late`: the routes' 503, the device approval's new `late` refusal included.

- **The bound is fixed: ten seconds (`PERSONAL_TOKEN_LOCK_WAIT_MS`), not derived from `params.server.timeoutSeconds`.**
  The shortest time limit a server may have is 30 s, so ten seconds leaves the route time to answer. A longer limit
  makes no longer wait useful: a person waiting at a page or a CLI is better told to try again. Ten seconds is also how
  long a frozen holder of the lock may sit idle before Postgres cuts it off (`idle_in_transaction_session_timeout`).
  The two clocks start at different moments, so a mint waiting behind a frozen one may answer `late` just before the
  frozen one is cut off; the person tries again. An app on 0.39.0 could set its own `lock_timeout` before
  `revokePersonalTokensIn`, to bound its own wait behind a mint whose waits were unbounded. Every lock wait of a mint
  or approval is now bounded (next point), and an idle one is cut off, so that wait ends, though not within one fixed
  time: a `lock_timeout` set only so that it could not hang can go, and one for a fixed answer time, or for two of the
  app's own transactions revoking one person, stays (the wave-7 review, docs/decisions/2026-12-22-wave7-review.md).
- **The bound carries over to the transaction's later lock waits, and that is wanted.** `lock_timeout` set with
  `set_config(…, true)` holds for the rest of the transaction. So a row the mint's statements must wait for (the cap's
  least-recently-used update, a row an app's transaction holds) bounds that wait at ten seconds too, and answers `late`
  the same way. Every wait a mint makes is then bounded alike, and nothing resets it mid-transaction.
- **The bound is per wait, not per request.** A mint whose waits add up (the lock, then a row the cap's update must
  wait for, then another) could pass a 30 s server limit before it answers, and the platform would cut the request off
  instead. Each wait is on a row an app's transaction or another mint holds, so more than one long wait in a request
  needs more than one stalled holder at once. That is accepted rather than tracked with an overall deadline.
- **A lock-timeout `late` spends nothing.** The wait fails the statement, and the whole transaction rolls back, the
  login's spend with it, so a command-line code may be traded again while it lives, and an approved device login
  collected by a later poll. A deadline's `late` is different: the deadline is checked in the insert, after the
  spend, and commits it. Leaving the approval as it was lets the person retry, which is what a wait that ran out asks of
  them.
- **Only an approval maps 55P03 to `late`.** A device-login denial takes no lock, so a 55P03 there is no wait of ours,
  and it is thrown as any other error would be.
- **Only the person's lock is bounded.** The single-tenancy provisioning lock and the app's own transaction, which
  takes the lock unbounded (`revokePersonalTokensIn`, `boundIdle: false`), keep their waits as they were. An app's
  transaction is the app's to pace.
- **One statement, ordered by a dependency.** `set_config('lock_timeout', …)` is a function in `FROM`, and the lock's
  argument reads its result (`0 * length(bound.setting)`), so Postgres cannot take the lock before the bound is set.
  This needs no second round trip on the Data API.
- **55P03 is read from the error itself, never its `cause`.** node-postgres and the Data API codec's
  `RdsDataDatabaseError` both carry the SQLSTATE on the error. The Data API sends a message only, so the codec now maps
  `canceling statement due to lock timeout` to 55P03. The emulator keeps the original `pg` error as the `cause`, and
  reading it would have let a codec without that mapping pass the contract proof.
- **The proof waits 400 ms, not ten seconds.** The three db functions take an optional `lockWaitMs`, which only the
  contract proof passes (`proveLockWaitBound`, `packages/kit/src/db/personal-tokens-proofs.ts`); the routes always use
  the default.
