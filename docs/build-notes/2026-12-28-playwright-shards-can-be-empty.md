# A Playwright shard can have nothing to run, and passes

2026-12-28, branch `feat/e2e-shards-input`, safeinsights/sssb#1314.

Measured on Playwright 1.66.1:

- `--shard=2/5` over a run with three groups to split printed nothing and exited 0. "No tests found" counts the tests
  before the split (`testCountBeforeSharding`).
- A shard gets each group (a file; a test under `fullyParallel`) that _starts_ in its range of test counts, so a file far
  larger than the rest leaves a shard empty even with files to spare: files of 10, 1 and 1 tests over 3 shards put
  nothing in the second.
- A skipped test weighs nothing in that split, so a skipped file after a large one can be all a shard gets: it reports
  one skipped test and exits 0.
- A project another depends on is not split: with `first` and `after` (depending on `first`) both named by `--project`,
  each shard that had a test of `after` had all of `first`.
- `--list` honours `--shard`, so an empty shard is known without running anything.
