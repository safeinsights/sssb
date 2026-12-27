# Contract database ports: retried when taken, and chosen below the ephemeral ranges

2026-12-27, branch `fix/contract-port-race`, safeinsights/sssb#1227.

Pack and consume asked the OS for its contract databases' ports (`listen(0)`), which answers from the ephemeral range,
so an outbound connection could take one before Postgres bound it. It also overwrote a caller's `CONTRACT_PG_PORT`.

- **Both fixes.** `startContractServer` tries another port when its own is taken, five in all, each logged, so an
  adopter's run survives a taken port whoever chose it. Pack and consume derives its contract port with `portForRoot`
  (`scripts/pack-and-consume/contract-ports.mjs`): 30100 in a main checkout, a port of the custom band in a linked
  worktree. Neither makes the other pointless: the retry is what holds when a port is busy, and the choice is what stops
  it being busy by chance.
- **`CONTRACT_PG_PORT` reaches the run.** A caller's value is the port of both shapes. A taken one is moved off like any
  other, and the log says where to.
- **One port, not one per app or per shape.** The shapes run one after the other, and a workspace's contract files one at
  a time (`fileParallelism: false` in both contract configs), each server stopped before the next starts. A port for each
  app would buy nothing and cost a second derivation in the generated config. A generated app's own default (5439, or
  5440-5639 in a worktree) was already below the ephemeral ranges.
- **Retry ports come from 30000-32767**, at random: below Linux's ephemeral range and macOS's, clear of the bands
  `@sssb/tools/ports` derives from. The kit takes no `@sssb/tools`, so it cannot derive one.
- **A half-bound server counts as taken.** Held on only one of `localhost`'s addresses, Postgres starts on the other and
  reports itself ready, while the suite's client may reach whoever holds the first.
