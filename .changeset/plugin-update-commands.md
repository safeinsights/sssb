---
'@sssb/tools': patch
'@sssb/create': patch
---

### The printed plugin update commands now move the plugin after the pin moves

**Kind.** operator

**Action.** optional

**What changed.** After `sssb pin` moved the plugin marketplace's `ref`, the two commands SSSB printed
(`claude plugin marketplace update sssb`, `claude plugin update sssb@sssb --scope project`) could leave the plugin where
it was, answering that it was already the latest. `sssb pin`, the release notes, `/sssb:upgrade` and the upgrade steps
now give `claude plugin marketplace add` with the new commit first, and say what to do for a user-scope install.

**To adopt.** If an earlier upgrade left your plugin behind, run `pnpm exec sssb doctor` on your own machine. It names the
installed commit and prints the commands, with the commit and the install's scope filled in. Run them from the workspace,
then restart Claude Code.
