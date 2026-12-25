# A coverage floor, held on pull requests into `main`

2026-12-25 · `ci/coverage-floor` · safeinsights/sssb#167

Coverage was reported on a push to `main` and gated nothing. `vitest.config.ts` now holds `coverage.thresholds` for the
whole run: statements 88.2, branches 84.2, functions 87.2, lines 90.2, half a point under CI's figures for `main` at
0.40.0.

1. **The floor runs where it can still stop a merge.** `checks.yml` turns coverage on for a pull request into `main` as
   well as for a push to it. On the push alone, a drop would fail after the merge, on the commit a release waits for.
   Integration branches go without: their tree is judged by the pull request into `main`, and their runs stay shorter.
2. **One floor for the merged run, not one per file or per shard.** A shard passes `--no-coverage.thresholds`, and
   `sssb ci merge-unit` checks them on the merged coverage.
3. **No `autoUpdate`.** It would rewrite the thresholds from whatever machine ran coverage. `pnpm coverage:ratchet`
   takes CI's four percentages, sets each half a point under, and refuses to lower one without `--allow-lower`.
4. **The percentages are given by name.** The run's summary page lists them in an order of its own, and positional
   arguments would let two be swapped unseen.
5. **What coverage counts is unchanged.** Widening it (safeinsights/sssb#141) lowers the figures, so that change sets
   the floor again with `--allow-lower`.

`pnpm verify` does not run coverage, so a drop shows first on the pull request. `pnpm test:coverage` over a subset of
the files fails the thresholds, since every other counted file then reads as uncovered.
