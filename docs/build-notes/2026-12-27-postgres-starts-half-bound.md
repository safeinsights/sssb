# Postgres starts with its port taken on one of localhost's addresses

2026-12-27, branch `fix/contract-port-race`, safeinsights/sssb#1227.

Measured on PostgreSQL 18.4, macOS: with `127.0.0.1:<port>` held by another process and `::1` free, the server logs
`could not bind IPv4 address "127.0.0.1": Address already in use`, listens on `::1` and reports itself ready. Only with
both held does it exit (`could not create any TCP/IP sockets`). So a failed start is not the only sign of a taken port:
the log of a successful one has to be read too.

`embedded-postgres` also keeps every instance it made and stops them all at process exit, waiting for an `exit` event
that a server which already failed to start never sends again. Its `process` field is cleared after a failed start.
