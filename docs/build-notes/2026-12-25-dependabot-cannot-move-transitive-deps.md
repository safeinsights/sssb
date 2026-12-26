# Dependabot's security updates cannot move a transitive dependency here

2026-12-25, `fix/dependency-alerts` (safeinsights/sssb#1217).

- **What happened.** The security-update runs for `axios`, `es-toolkit` and `semver` ended
  `security_update_not_possible`, though each fix was inside the range that asks for the package. Dependabot runs
  `pnpm update <pkg>@<version> --lockfile-only --no-save -r`, which without `--depth` exits 0 and leaves a
  transitive dependency where it was (reproduced with pnpm 11.14.0). A `depth: Infinity` line in
  `pnpm-workspace.yaml` did not change that. The `parse5` and `domutils` runs ended the same way.
- **The fix, by hand.** `pnpm update -r --depth Infinity --lockfile-only <pkg>...`, then `pnpm dedupe --lockfile-only`.
  An auto-installed optional peer (`terser`) did not move even so: add a temporary `overrides` entry, run
  `pnpm install --lockfile-only`, take the entry out and run it again.
- **Out of range may not mean unfixable.** The alert named `parse5` 8, and its parent asked for 7: a later release of
  the parent (`hast-util-raw` 9.2, inside its own parent's range) asks for 8. Update the parent.
