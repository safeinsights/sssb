# The commands SSSB prints for an installed plugin after its pin moves

2026-12-27 · `fix/plugin-update-commands` · safeinsights/sssb#1278

`sssb pin`, `sssb doctor`, the release notes, `/sssb:upgrade` and the adopter reference give `claude plugin marketplace
add '<repo>#<commit>' --scope project` ahead of `marketplace update` and `plugin update`. Observed with Claude Code
2.1.354 in a scratch `CLAUDE_CONFIG_DIR`: with the marketplace registered at the old commit, the last two answer "already
at the latest version"; after the `add`, the update installs the pinned one and `.claude/settings.json` is unchanged.

**Unsettled:** Claude Code's docs say a marketplace whose source changed in settings is fetched again in the background
after a session starts. That was not tried in an interactive session (a scratch config has no login), and a `-p` run did
not do it. The `add` form works either way, so nothing waits on the answer.

**`marketplace update` stays, though the `add` alone moved the marketplace** where it was tried: it does no harm, and the
printed sequence is one that was run as it stands.

**One source where a package can have one.** `pin` and `doctor` print from
`packages/tools/src/commands/plugin-commands.js`. The release notes' script is copied alone into the release job, with
nothing to import from, and the other two are prose, so `tests/tooling/plugin-commands.test.ts` holds each to that
module. `docs/adopting.md`, which is kept short, sends the person to `sssb doctor`.

**A user-scope install cannot be read from the workspace**, so `pin` and the prose say to look in `claude plugin list`
and end the last command with `--scope user`, in doctor's words for it. Doctor reads the record and prints the scope it
found.
