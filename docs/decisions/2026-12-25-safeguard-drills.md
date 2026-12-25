# Safeguards are drilled on every pull request into main, from a chosen list

2026-12-25 · `test/safeguard-drills` · safeinsights/sssb#1205

Four row locks could be taken out with every test green, though each line was covered
(`docs/build-notes/2026-12-25-overlap-proofs-by-held-row.md`). `pnpm drill` takes the safeguards named in
`scripts/drills/list.mjs` out one at a time and fails unless the test each names fails.

- **A chosen list, not a mutation tool.** Mutating the framework at large would run a suite of 12,400 cases many times
  over. The list holds what would be a security or correctness failure nobody sees: locks, tenant isolation,
  authorization, the cross-site guard, credentials' expiry and revocation, the webhook target check.
- **On the change, not on a schedule.** The pull request that leaves a safeguard unguarded is the one to go red. A
  dated record of the last run, failing CI when it is old, was considered and refused: it would fail an unrelated pull
  request because time had passed, and could be renewed without running anything. The whole list runs each time, since a
  safeguard can be weakened from a file no entry names; if it outgrows about five minutes, a pull request runs the
  entries whose files it changes and a push to `main` runs them all.
- **The tree is never edited.** `vitest.drill.config.ts` serves the one file without its safeguard as Vitest loads it, so
  drills run side by side and an interrupted one leaves nothing behind. What it cannot reach: a file a test reads from
  disk (the authorization scan's routes) and one Node loads itself (`packages/tools`).
- **The named test must be the one that fails.** A drill that breaks the file's syntax fails every test, and would pass
  for noticed otherwise. The tests are first run unbroken, and a drill whose test never loads the file is a miss.
- **Not a required check yet.** That is a ruleset change; until then a red one blocks no merge, only a release.
