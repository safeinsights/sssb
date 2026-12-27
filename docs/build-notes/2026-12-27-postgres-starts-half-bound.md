# Postgres starts with its port taken on one of localhost's addresses

2026-12-27, branch `fix/contract-port-race`, safeinsights/sssb#1227.

Measured on PostgreSQL 18.4, macOS: with `127.0.0.1:<port>` held by another process and `::1` free, the server logs
`could not bind IPv4 address "127.0.0.1": Address already in use`, listens on `::1` and reports itself ready. Only with
both held does it exit (`could not create any TCP/IP sockets`). So a failed start is not the only sign of a taken port:
the log of a successful one has to be read too.

`embedded-postgres` also keeps every instance it made and stops them all at process exit. Its `stop()` waits for an
`exit` event that a server which failed to start has already sent, so it never settles (checked: still pending after
5 s), and the exit hook waits out its 10-second limit. The runner clears the instance's `process` field after a failed
start.

`VITEST_MAX_WORKERS` overrides a config's `fileParallelism: false` (Vitest 4.1.12, seen in pack and consume's contract
run, whose two files took 30.6 s of tests in 15.6 s). A port that is safe only because files run one at a time is not
safe.
