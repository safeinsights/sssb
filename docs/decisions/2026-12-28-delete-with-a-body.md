# `pnpm dev` and an e2e build refuse a DELETE with a body, in the request proxy

2026-12-28, branch `fix/delete-with-a-body`, safeinsights/sssb#1342.

An app's deployed sandbox saw a `DELETE` with a body answer 403 behind `SssbApp`'s distribution, before the app was
reached; the same body on a `PATCH` passed, and so did a `DELETE` without one. SSSB has not reproduced it, having no live
stack, and the cause is not established (the issue says what is known). Nothing local showed it. An app's author has to
meet it before a deployment does, and nothing SSSB says may state a cause.

**Where: `withAuthProxy`, on a simulated server.** The proxy sees every client and every `/api` route. The issue named
two other places:

- **The cross-site guard** (`refuseCrossSite`) sees every client too, but not the routes a machine calls (`webhooks/`,
  `service/`), which are behind the same distribution. It also runs in real mode, and would need the run mode to be
  told apart; and it is a security control, which this is not.
- **A lint rule** sees only a literal `fetch(…, { method: 'DELETE', body })`: not a helper that takes the method as an
  argument (the kit's own `team-actions.ts` has one), not another program's client.

**Only a simulated server that is not a hosted demo refuses**: the servers the dev-host refusal beside it covers. On a
deployed one, a real build or a demo (`DEMO_MODE=1`), there is nothing to gain and something to break: behind `SssbApp`
the request has been seen not to reach the server, and an app served another way may take one today. A warning in a real
server's log was rejected for the same reason: mostly a server that is not affected would print it. The cost is that
such an app's `pnpm dev` and e2e runs refuse what its deployment accepts, so the changeset files the action as required.
An option on `withAuthProxy` to switch the refusal off was rejected until an app needs it: RFC 9110 (section 9.3.5)
gives a body on a `DELETE` no defined meaning and says some implementations may reject it, so moving it is right there
too.

**How it knows there is a body.** Measured on Next 16.5.3, in the proxy and in a route handler, with `fetch` and
`XMLHttpRequest` in Chromium, Playwright's request context, Node's `fetch` and `http`, and curl, under `next dev` and on a
production build:

- `request.body` is a stream for every `DELETE`, one without a body included, so it says nothing.
- A body comes with a `Content-Length` above zero, or with `Transfer-Encoding: chunked` when it is streamed.
- A `DELETE` without a body carries neither, or `Content-Length: 0` when it was given an empty string. A client can frame
  an empty body as chunked, so that case alone is settled by reading a clone of the request.

**What it does not see.** A unit test that calls a handler itself passes no proxy, and a plain `Request` made in Node
carries no `Content-Length`. `dev:real` is real mode. The guide says so.

**400, not the deployment's 403.** In an app on SSSB a 403 says the person may not act, which would send its author
looking in the wrong place. The answer's `message` and one line in the server's log name the fix.

If the live check in the cutover checklist (`origin-not-publicly-reachable`) finds a way for the distribution's function
to carry such a request, the refusal and its line in the guide can go.
