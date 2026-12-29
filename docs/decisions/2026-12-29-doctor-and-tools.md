# Doctor and tools: peer ranges, the server's name, repository URLs, the first plugin install

2026-12-29 · `fix/doctor-and-tools` · safeinsights/sssb#1302, #1321, #1287, #1362, #1292

- **`serve-standalone` names the server `localhost` and resolves it IPv4 first (#1302).** `check-server` starts its server
  with `HOSTNAME=localhost` alone. That binds the one address `localhost` resolves to first, which on macOS is `::1`, and
  this server is also asked at `127.0.0.1` (the showcase's `e2e-parallel` waits on it). So it is started with
  `--dns-result-order=ipv4first`: the socket stays where it always was, and Next's own name agrees with it. Measured on a
  real-mode build of the starter with made-up Clerk keys: before, no page or health request was answered, by name or by
  address; after, both answered 200 by `localhost` and by `127.0.0.1`. `[::1]` is not answered, as before.
- **A peer below the kit's range fails doctor; above it, only pglite does (#1321).** A new `react` or `typescript`
  minor, or a new `next` major, may well work, and a gate that failed it would fail an app for being ahead. (One that the
  root declares and the app does not, `typescript` in a generated workspace, still fails by the older check: pnpm then
  gives the kit a second copy, in range.) pglite's range is a list of the majors SSSB
  tested, and a world one wrote is not opened by another. The comparison is the `semver` package's, a new dependency of
  `@sssb/tools`: the ranges hold `||` and a prerelease floor. It lives in its own module, since `doctor-checks.js` is
  loaded by commands that run with nothing installed.
- **A repository URL is anchored on the host; npm's shorthand counts only in `package.json` (#1287).** `owner/name` and
  `github:owner/name` are read from a manifest's `repository`. A marketplace's `git` source and a git remote take a URL
  alone: there, a bare `owner/name` is a local path.
- **The marketplace is added ahead of a first install (#1292).** Tried in a scratch `CLAUDE_CONFIG_DIR` with Claude Code
  2.1.354: on a machine holding the marketplace at one release, `plugin install` in a workspace pinning a newer one
  installed the older; with `marketplace add '<repo>#<commit>'` first it installed the pinned one, there and on a clean
  config, and left the workspace's settings as they were. No `marketplace update` is needed between the two. Doctor
  prints the step only for a marketplace of SSSB's pinned at a full commit, and not where the machine reads it from a
  local directory. Whether an interactive session start re-points the marketplace by itself was not tried.
- **Not done: safeinsights/sssb#244** (a `PORT` in the environment). Its fix is in the apps' start scripts or Playwright
  configs, not in the lines this change touched.
