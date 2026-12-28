# A Playwright shard can have nothing to run, and passes

2026-12-28, branch `feat/e2e-shards-input`, safeinsights/sssb#1314.

Measured on Playwright 1.66.1:

- `--shard=2/5` over three spec files printed nothing and exited 0. "No tests found" is judged before the split.
- A shard gets each group (a file; a test under `fullyParallel`) that _starts_ in its range of test counts, so a file far
  larger than the rest leaves a later shard empty even with more files than shards.
- A project another depends on is not split: with `first` and `after` (depending on `first`) both named by `--project`,
  each non-empty shard ran all of `first`. It ran in no shard that had no test of `after`.
- `--list` honours `--shard`, so an empty shard is known without running anything.
