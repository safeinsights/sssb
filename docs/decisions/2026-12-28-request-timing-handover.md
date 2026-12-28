# The request-timing line ends when the answer is handed over, not when the response closes

2026-12-28 · `fix/request-timing-gaps` · safeinsights/sssb#1312

The line (safeinsights/sssb#1237) was written on the response's `close`. A server function frozen as soon as it has
answered gets `close` only when it thaws, so the freeze was in `totalMs` and `appMs`.

## `prefinish`, not `finish`

Both were tried on a `next build` of the starter (Next 16.5.3, Node 24.18, served by `sssb serve-standalone`), with a
temporary page that streams its body behind a 300 ms `Suspense` boundary and a 32 MB route. Times are from the
request's arrival, in milliseconds:

| Case                                                                     | `prefinish`            | `finish` | `close` |
| ------------------------------------------------------------------------ | ---------------------- | -------- | ------- |
| Streamed page                                                            | 305.1                  | 305.3    | 305.4   |
| The server busy for 400 ms from `end()`                                  | 305.5                  | 705.2    | 705.4   |
| The server stopped (`SIGSTOP`) for 400 ms once the client had every byte | 305.8                  | 707.3    | 707.5   |
| A reader of the 32 MB route that waits 1.5 s before reading              | 1558.7                 | 1558.9   | 1559.2  |
| The client leaves in the middle of the body                              | 28, on a dead response | never    | 27.7    |

`finish` is the callback of the last write, so it waits for a turn of the event loop that a frozen server does not
have, even when the client already holds the whole answer. `prefinish` is emitted inside `end()`. A streamed page does
not outlast it: `end()` is called after the last part is written, and waits for a slow reader's backpressure first, so
no body follows `prefinish` but what already sits in the socket.

So the line is written on `prefinish` when the socket is alive and holds nothing. That is the only case in which
`aborted: false` is safe to say there, and in every run above with a client that stayed, it was the case. Where bytes
still wait in the socket (a large `end(chunk)` the socket cannot take at once), the line is written on `finish`, or on
`close` if the connection goes first, so `aborted` means what it meant. Such a response still counts a freeze. On
`close` alone: a request aborted before its answer. Whichever comes first writes; the rest do nothing.

A call still in flight when the line is written is counted up to then, and work after it is counted nowhere, as work
after `close` was before. `cold` is judged from that moment too.

## `rsc` and `prefetch`

Next's router sends `rsc: 1` when it asks for a page's data (a click, a refresh, a prefetch), and adds
`next-router-prefetch` or `next-router-segment-prefetch` to what it fetches ahead of a click
(`next/dist/client/components/app-router-headers`). The line reads them as the request arrives and records two
booleans. The `_rsc` query parameter is never read.

Two fields, because a production build prefetches every link in view: with `rsc` alone, prefetches would be counted as
clicks. A full prefetch (`<Link prefetch={true}>`) sends no prefetch header, since it asks for what a click would, and
reads as a click.

## KeyValueStore is storage

AWS documents one data-plane host, `<account-id>.cloudfront-kvs.global.api.aws`. It is counted in `storage*` rather
than in a bucket of its own: it is a store of keys and values, and two more fields on every line are not worth it for a
call few apps make. CloudFront's own API, which creates a store, stays `other`.

## `v` stays 1

The type promised nothing about `v` beyond what the first record said, that it lets a later change to the fields say
so. It now says: `v` changes when a field is removed or comes to mean something else, and a new field leaves it. A
reader takes fields by name, and the metric filter (`{ $.sssb = "request-timing" }`) matches as before. `totalMs`
ending earlier is the fix of a wrong number, not a new meaning.
