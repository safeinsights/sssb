---
'@sssb/tools': patch
'@sssb/create': patch
---

### `sssb pin` raises the secret scan's `@sssb/tools` floor

**Kind.** none

**Action.** none

**What changed.** Beside the workflow's and the marketplace's pins, `sssb pin` raises `SSSB_TOOLS_FLOOR` in the
generated `secret-scan` job to the lower bound of the root `package.json`'s `@sssb/tools` range. Only a line that
declares the variable as a key (`SSSB_TOOLS_FLOOR:`) is a floor, never a line of the step's script that reads it. It
never lowers the floor, reports one already at the range's lower bound however it is written (`0.03.0`) as already
there, and says when a floor is above the range, when the range is not a registry version (`^x.y.z`, `~x.y.z` or
`x.y.z`), or when no workflow holds a floor though one runs `sssb check-gitleaks`, as a workflow generated before this
release does until you apply the scaffold entry that adds it. When the command refuses, it says to raise the floor by
hand as well as the two pins. Its `--help` line, and the line on `sssb pin` in a generated workspace's `CLAUDE.md`,
name the floor too.
