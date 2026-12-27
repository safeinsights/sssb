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
- **One port, not one per app or per shape.** A port of each app's own would cost a second derivation in the generated
  config, and the retry already covers the one case where two apps want the port at once: the next bullet. A generated
  app's own default (5439, or 5440-5639 in a worktree) was already below the ephemeral ranges.
- **Two apps' contract files can run side by side.** Both contract configs say `fileParallelism: false`, but
  `VITEST_MAX_WORKERS` overrides it, so where it is set (a wrapper that caps a machine's workers, say) both apps' servers
  start at once and one finds the port taken. It now moves. This run of pack and consume did it (2026-12-27: `port 24323
is taken; trying port 31058`), and it is the likely cause of the two failures the issue reports, which a run by hand
  did not reproduce.
- **Retry ports come from 30000-32767**, at random: below Linux's ephemeral range and macOS's, clear of the bands
  `@sssb/tools/ports` derives from. The kit takes no `@sssb/tools`, so it cannot derive one.
- **A half-bound server counts as taken.** Held on only one of `localhost`'s addresses, Postgres starts on the other and
  reports itself ready, while the suite's client may reach whoever holds the first.
