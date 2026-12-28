# The request-timing line ends when the answer is handed over, not when the response closes

2026-12-28 · `fix/request-timing-gaps` · safeinsights/sssb#1312

The line (safeinsights/sssb#1237) was written on the response's `close`. A server function frozen as soon as it has
answered gets `close` only when it thaws, so the freeze was in `totalMs` and `appMs`.

## `prefinish`, not `finish`

Both were tried on a `next build` of the starter (Next 16.5.3, Node 24.21.0, served by `sssb serve-standalone`), with a
temporary page that streams its body behind a 300 ms `Suspense` boundary and a 32 MB route. Times are from the
request's arrival, in milliseconds:

| Case                                                                     | `prefinish`            | `finish` | `close` |
| ------------------------------------------------------------------------ | ---------------------- | -------- | ------- |
| Streamed page                                                            | 305.1                  | 305.3    | 305.4   |
| The server busy for 400 ms from `end()`                                  | 305.5                  | 705.2    | 705.4   |
| The server stopped (`SIGSTOP`) for 400 ms once the client had every byte | 305.8                  | 707.3    | 707.5   |
| A reader of the 32 MB route that waits 1.5 s before reading              | 1558.7                 | 1558.9   | 1559.2  |
| The client leaves early in the 32 MB route                               | 28, on a dead response | never    | 27.7    |

`finish` is the callback of the last write, so it waits for a turn of the event loop that a frozen server does not
have, even when the client already holds the whole answer. `prefinish` is emitted inside `end()`. A streamed page does
not outlast it: `end()` is called after the last part is written. A piped body waits for a slow reader's backpressure
before it calls `end()`, as the 32 MB route's did, so little or nothing of it follows `prefinish`.

So the line is written on `prefinish` when the socket is alive, has met no error and holds nothing. Where bytes still
wait in the socket (a large `end(chunk)` the socket cannot take at once), the line is written on `finish`, or on
`close` if that comes first, so `aborted` means what it meant. Such a response still counts a freeze. A request aborted
before its answer is written on `close`. Whichever comes first writes; the rest do nothing.

## `aborted` asks the socket, not `writableFinished`

A review ran the line on Node 24.18.0, which CI runs, and 24.21.0, and found them to differ. Before 24.21, `finish` is
emitted for a write that failed, and `writableFinished` is computed from the socket's buffer, which is empty once a
dead socket has thrown it away. So an answer cut off by its client read `aborted: false`, on the old `close` line too.
And on either version, a client that resets the connection while the server is busy leaves a socket that is not yet
destroyed, holding nothing, when `end()` writes to it: only `socket.errored` says so. So `prefinish` and `finish` both
ask the socket, and `close`, reached without a line, is always an abort.

One case errs the other way, and is left: a large answer whose client resets the connection, rather than closing it,
the instant it has the last byte can read `aborted: true` (a review measured 0.7 to 3% of 3 MB answers to a client
built to do that, on 24.18.0 and 22.23.3).

A call still in flight when the line is written is counted up to then, and work after it is counted nowhere, as work
after `close` was before. `cold` is judged from that moment too.

## `rsc` and `prefetch`

Next's router sends `rsc: 1` when it asks for a page's data (a click, a refresh, a prefetch), and adds
`next-router-prefetch` or `next-router-segment-prefetch` to what it fetches ahead of a click
(`next/dist/client/components/app-router-headers`). The line reads them as the request arrives and records two
booleans. The `_rsc` query parameter is never read.

Two fields, because a production build prefetches every link in view: with `rsc` alone, prefetches would be counted as
clicks. The request a `<Link prefetch={true}>` makes for a page's dynamic data sends no prefetch header, since it asks for
what a click would, and reads as a click.

## KeyValueStore is storage

AWS's endpoint table lists one data-plane host, `<account-id>.cloudfront-kvs.global.api.aws`. It is counted in `storage*` rather
than in a bucket of its own: it is a store of keys and values, and two more fields on every line are not worth it for a
call few apps make. CloudFront's own API, which creates a store, stays `other`.

## `v` stays 1

The type promised nothing about `v` beyond what the first record said, that it lets a later change to the fields say
so. It now says: `v` changes when a field is removed or comes to mean something else, and a new field leaves it. A
reader takes fields by name, and the metric filter (`{ $.sssb = "request-timing" }`) matches as before. `totalMs`
ending earlier is the fix of a wrong number, not a new meaning.
