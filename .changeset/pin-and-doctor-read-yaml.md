---
'@sssb/tools': patch
---

### `sssb pin` and `sssb doctor` read a workflow's YAML, not its lines

**Kind.** none

**Action.** none

**What changed.** Both now take a pin only from a `uses:` key and a secret-scan floor only from an `env` map, so a line
of a script is neither, and a `#` comment in a script no longer counts as reading the floor. `sssb pin` names each job
that runs the check with no floor, as `sssb doctor` does. It refuses, instead of leaving it behind, a call of SSSB not
yet on the release commit that it cannot edit (in a flow map, say), and prints nothing from your files with a control
character in it.
