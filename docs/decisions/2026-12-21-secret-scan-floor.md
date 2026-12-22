# The generated secret scan's `@sssb/tools` floor is the generator's version, raised by `sssb pin`

2026-12-21 · `fix/secret-scan-tools-floor` · safeinsights/sssb#1114

A generated workspace's `secret-scan` job runs `sssb check-gitleaks` from the `@sssb/tools` range its root
`package.json` names. A pull request could lower that range, in the same pull request, to a release whose check lacks a
later pass (the defaults-free pass of safeinsights/sssb#941, say), and its own check would run without it. The check
step now carries `SSSB_TOOLS_FLOOR` and refuses a range whose lower bound is below it, naming both, before it fetches
anything.

- **The floor is the generator's version**, not a separate constant raised when a pass is added. A release of
  `@sssb/tools` has every pass the release of `@sssb/create` beside it was written for (one fixed version group), so
  the generator's version is always a sound floor, and every release raises it with nothing to remember. A separate
  constant would bump less often, but a release that adds a pass could forget it, and a test could only check that the
  constant moved, not that it moved far enough. The test pins the generated floor to `@sssb/create`'s own version
  (`tests/tooling/create-generate.test.ts`).
- **`sssb pin` raises it** to the lower bound of the root `package.json`'s `@sssb/tools` range, the same moment it
  raises the two pins, and never lowers it. Not to the installed version: a range left at `^0.40.0` while `0.40.2` is
  installed would then be refused by the step pin just wrote. A floor above the range is left, and the run says the
  scan refuses that range. A workflow generated before the floor gets a note, not a refusal, and the release notes'
  scaffold entry shows the lines to add.
- **Bash, in the step.** The range is already checked against `^[~^]?x.y.z$` there; the floor is held to `x.y.z` the
  same way, each part at most nine digits (a part of 2^64 or more would wrap in the shell's arithmetic and pass), and
  the two are compared as integers (`10#`, so a leading zero is not octal). No Node one-liner: it would
  be a second interpreter reading values the shell has already checked.
- **What it does not stop.** The floor is in the workflow, which the pull request can also change: lowering it is an
  edit to `.github/workflows/checks.yml` rather than to `package.json`, where the generated `CODEOWNERS` and a
  reviewer see a security step change, not a dependency range. The same holds for the other files the job runs from
  the pull request's checkout: `.github/scripts/secret-scan-range.sh`, which picks the range both passes read and runs
  before the check (where it could also change the later steps' environment), and `.nvmrc`, which picks the Node and
  so the npm the check step uses. A workspace that upgrades without running `sssb pin` keeps its old floor, and
  nothing reports a floor behind the range (safeinsights/sssb#1184). A floor read from the default branch instead (a range
  may not drop below the default branch's) would hold without the workflow's help, but the workflow that reads it is
  the pull request's too, and it would refuse a deliberate rollback of `@sssb/*` until the default branch had it.
