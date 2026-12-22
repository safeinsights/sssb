# A throttled Data API rollback is sent again

2026-12-21 · `fix/rds-data-rollback-resend` · safeinsights/sssb#358

The Data API's resume decision (2026-11-24, in the frozen `docs/decision-log.md`) said commits and rollbacks are never
sent again. That stays true for a commit, and is now false for a rollback after a throttle.

- **Sent again after a throttle, within the call's budget.** A second rollback can change nothing: if the first one
  ended the transaction, the second is answered `TransactionNotFoundException`, which `rollbackTransaction` already
  counts as done. Not sending it left the transaction open, with its claim rows and the migration lock held, until the
  Data API's three idle minutes ran out. The resend waits for a probe as a throttled `BeginTransaction` does, so the
  cost is at most the resume budget (18 s by default, `DATABASE_RESUME_BUDGET_MS`) on a request whose rollback keeps
  being throttled, with the work's own error still the one thrown.
- **Not after a client `TimeoutError`.** SSSB builds the Data API client with no request timeout
  (`packages/kit/src/adapters/real/db-data-api.ts:41`, `maxAttempts: 1` alone), so it sets none that could fire on a
  rollback, and a timeout would not say whether the rollback reached the server anyway. Rejected: resending on it as
  well, a branch SSSB's own client does not reach.
- **Not after a statement timeout or any other error.** As before, the rollback's failure is final and kept beside the
  work's error (`rollbackError`).
- **A commit, still never.** A commit whose first attempt went through would be answered `TransactionNotFoundException`
  on the resend, and its outcome lost.

An outside pull request (safeinsights/sssb#823) proposed the same resend, plus the `TimeoutError` case above. This
change was written here instead.
