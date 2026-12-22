---
'@sssb/tools': patch
'@sssb/create': patch
---

### `sssb pin` no longer says it cannot edit the secret scan's own script lines

**Kind.** none

**Action.** none

**What changed.** On a workflow that the generator wrote, `sssb pin` raised `SSSB_TOOLS_FLOOR` correctly. It also
printed a "cannot edit" note for each line of the step's script that reads the variable, and it took those lines for a
floor. As a result, a step pasted without its `env` was never told that it has no floor. It now treats only a line
that declares the variable as a key (`SSSB_TOOLS_FLOOR:`) as a floor. A floor already at the range's lower bound but
written differently (`0.03.0`) is reported as already there. When the command refuses, it now says to raise the floor
by hand, as well as the two pins. Its `--help` line, and the generated README's line on `sssb pin`, name the floor too.
