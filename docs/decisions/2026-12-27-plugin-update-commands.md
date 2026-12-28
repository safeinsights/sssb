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
`packages/tools/src/commands/plugin-commands.js`. The release notes' script is copied into a release job that has no
`node_modules`, so it imports nothing from the packages, and the reference and `/sssb:upgrade` are prose:
`tests/tooling/plugin-commands.test.ts` holds each of the three to that module. `docs/adopting.md`, which is kept short, sends the person to `sssb doctor`.

**A user-scope install cannot be read from the workspace**, so `pin` and the prose say to look in `claude plugin list`
and end the last command with `--scope user`, in doctor's words for it. Doctor reads the record and prints the scope it
found.

**A `git` source whose url lacks `.git` is rewritten by the `add`** (watched: Claude Code appends it and reformats the
settings file, where with `.git` the file is left alone). Nothing narrows what is printed for it: the source is the same
one, the change shows in the person's diff, and a generated workspace declares a `github` source. The `ssh` and scp forms
were not tried.

**`claude plugin install` takes the marketplace as it is held too** (watched), so a first install on a machine holding an
older commit installs that one. Doctor then reports it and prints these commands; the install instructions are unchanged
(safeinsights/sssb#1292).
