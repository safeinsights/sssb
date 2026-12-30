---
'@sssb/tools': patch
'@sssb/create': patch
---

### A first plugin install takes the commit your settings pin

**Kind.** scaffold

**Action.** optional

**What changed.** `claude plugin install` takes the commit Claude Code already holds the `sssb` marketplace at, which another workspace on the machine may have set. `sssb doctor` now prints `claude plugin marketplace add '<repo>#<commit>' --scope project` ahead of the install where your settings pin one, and a new workspace's `CLAUDE.md` and README give both commands.

**To adopt.** In your own `CLAUDE.md` and README, give the marketplace command ahead of the install, with `<repo>` and `<commit>` the `repo` and `ref` in `.claude/settings.json`:

```sh
claude plugin marketplace add '<repo>#<commit>' --scope project
claude plugin install sssb@sssb --scope project
```
