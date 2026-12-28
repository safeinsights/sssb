---
'@sssb/tools': patch
---

### `sssb doctor` reports a plugin at another commit, and a secret-scan floor behind the range

**Kind.** operator

**Action.** optional

**What changed.** `sssb doctor` compares two more things with what the workspace pins. Both are reports, never failures.
When the Claude Code plugin installed on your machine is not at the commit `.claude/settings.json` pins SSSB's
marketplace at, it names both commits and the commands that move it; a record that names no commit reads "not checked",
and a user-scope install is named as one copy for every workspace on the machine (none of this is read when `CI` is
set). And it reports a workflow whose `SSSB_TOOLS_FLOOR` is below the lower bound of the root `package.json`'s
`@sssb/tools` range, a floor line `sssb pin` cannot edit, and a job that runs `sssb check-gitleaks` with no floor or
with one no script reads, in CI too. Where `@sssb/tools` is not a registry version, the floor reads "not checked".

**To adopt.** Run `pnpm exec sssb doctor` on your own machine after you upgrade, and follow any new line. The plugin
line's first command adds the marketplace at the new commit: without it, `claude plugin update` can answer that the old
commit is already the latest. A floor behind the range is raised by `pnpm exec sssb pin`.
