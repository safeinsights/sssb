---
'@sssb/tools': patch
---

### `sssb pin` raises the secret scan's `@sssb/tools` floor

**Kind.** none

**Action.** none

**What changed.** Beside the workflow's and the marketplace's pins, `sssb pin` raises `SSSB_TOOLS_FLOOR` in the
generated `secret-scan` job to the lower bound of the root `package.json`'s `@sssb/tools` range. It never lowers it, and
says when a floor is above the range or when a workflow that runs `sssb check-gitleaks` has none.
