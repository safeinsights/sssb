# safeguard-drills and e2e-reach are required checks, so neither is ever skipped

2026-12-26 · `ci/require-drills-and-reach` · safeinsights/sssb#1205, safeinsights/sssb#1208

The maintainer asked for both to hold a pull request into `main` back. `2026-12-25-safeguard-drills.md` and
`2026-12-25-e2e-reach.md` left that as a ruleset change. GitHub counts a required check that is **skipped** as passed,
and judges it by name on the head commit, whichever run posted it. Both jobs were skipped on some runs.

- **`safeguard-drills` runs on every run.** It ran only on a pull request into `main` and a push to it. Two ways a skip
  could reach `main` were found: a pull request retargeted from an integration branch with no push, and, on every
  release, the integration branch's own push run, whose checks sit on the commit that is the head of its pull request
  into `main` (the last two carried one skipped and one passed). Which counts is a matter of which came last. Running
  it always leaves no skip to count, and costs about two minutes beside longer jobs.
- **Refused: a third job in `retarget.yml`.** It would have covered the first way and not the second.
- **`e2e-reach` always runs, and is red when the app checks are.** It was skipped when `sssb` had not passed. That looked
  safe, since `sssb / all-checks` is red then, but "Re-run failed jobs" turns `all-checks` green before `e2e-reach` has
  run again, and the first attempt's skip could count in between, long enough for a merge. The cost is a second red
  check beside the one to fix, whose message says so.
- **On a documentation-only change `e2e-reach` passes without judging**, and a step says so: no e2e suite ran.
- **Required on the integration branches too**, at the maintainer's word: both jobs run in full there, so a slice that
  weakens a safeguard or adds a page no spec opens is stopped on its own pull request, not on the release's. The cost is
  that a page whose spec comes in a later slice is named in `scripts/e2e-reach/named.mjs` until then.
