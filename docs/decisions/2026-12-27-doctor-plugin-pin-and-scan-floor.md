# What `sssb doctor` says of an installed plugin off its pin, and of a secret-scan floor behind the range

2026-12-27 · `fix/doctor-plugin-and-scan-pins` · safeinsights/sssb#1200, safeinsights/sssb#1184

Both are reports, never failures: the install is a person's, and the workflow is the workspace's own file.

**The plugin line was built on what Claude Code 2.1.354 does**, watched in a scratch `CLAUDE_CONFIG_DIR`, since its
docs do not say:

- The record holds `gitCommitSha`, the full commit, and `version`, its first 12 characters where the plugin's manifest
  names no version (a manifest's own number, or `unknown`, otherwise). Doctor compares the SHA, else a version that is
  itself a commit prefix, else says it cannot tell.
- After the pinned `ref` moves, `claude plugin marketplace update` and `claude plugin update`, the commands the release
  notes give, answer "already at the latest version". So doctor prints `claude plugin marketplace add
'<repo>#<sha>' --scope project` ahead of them, which re-points the marketplace and leaves the settings file as it was
  (safeinsights/sssb#1278 is the same gap in `sssb pin`'s own output).
- With a user-scope and a project-scope install, a session loads the one recorded first, watched in non-interactive
  runs with them in either order. Doctor judges that one, and its update command names that one's scope: installing at project scope would not
  displace an earlier user-scope one.

**Only SSSB's marketplace, at a full SHA, is compared.** Its plugins are directories of the marketplace's repository, so
the installed commit is the marketplace's; another marketplace's plugin may come from a repository of its own. A branch,
a tag, no `ref` or a marketplace this machine has from a local directory has no commit to compare, and the line says so
or says what it said before. The pin report already covers a `ref` that is not the release commit. A `git` url counts
only with github.com as its host, because doctor prints it in a command.

**A user-scope install is a note on the line**, not a line or a status of its own: the plugin is the pinned one or it is
not, and whose scope it is does not change that.

**The floor's value is read with `sssb pin`'s readers** (`floorLines`, `lowerBoundOf`, `toolsSpecOf`), and whether it
binds anything is read from the workflow's YAML, as the branch lists are: a job that runs `sssb check-gitleaks` needs a
floor in its `env` that a step's script reads, since an `env` alone checks nothing and a floor in one job binds no
other. That differs from `pin`, which notes a missing floor only when no workflow has one. Doctor says nothing of the
floor in SSSB's own repository, where `@sssb/tools` is source and no range can sit behind it. It does not defend against
a workflow written to hide what it does (a check run through a script file, say): whoever can write that can lower the
floor.
