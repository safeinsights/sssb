# Amendment: the coverage ratchet is a command, not `autoUpdate`

2026-12-25 · `ci/coverage-floor` · safeinsights/sssb#167

This amends the frozen `docs/build-notes.md` and the comment `vitest.config.ts` carried, which expected the ratchet to
be Vitest's `thresholds` with `autoUpdate`, about 2% under the baseline, once CI had given one. The thresholds are in,
half a point under; `autoUpdate` is not.
The floor is raised by hand with `pnpm coverage:ratchet`, from the summary page of a `main` run
(`docs/decisions/2026-12-25-coverage-floor.md`).
