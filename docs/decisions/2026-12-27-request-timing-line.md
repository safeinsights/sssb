# A per-request timing line, opt-in, with the database timed at the driver

2026-12-27 · `feat/request-timing-line` · safeinsights/sssb#1237

Nobody could see where a deployed request's time went: Lambda logs one total per request, with no route and no split,
so every database-cost issue (#1230, #1232, #1233) estimated its saving from a model. `@sssb/kit/observability/request-timing`
now writes one JSON line per request, its fields named in `@sssb/kit/core/log-terms` (`RequestTimingLine`,
`REQUEST_TIMING_FIELDS`, `REQUEST_TIMING_FILTER_PATTERN`). The issue's three open questions, and the choices made
building it:

- **Opt-in, not on by default.** An app turns it on with one line in `register()` of its `src/instrumentation.ts`
  (the module's header has the line), and the starter does not have it. The line costs log volume on every request,
  about 400 bytes, and it reads a Next internal (below), which an upgrade could move. It is a measuring tool an operator
  turns on to answer a question, and before and after a change. The guide's `vendors-and-environment` topic says how.
- **The Data API's describes are counted apart**, `dbDescribeCalls` and `dbDescribeMs`. They are the cold cost #1230
  targets: on the emulator, a cold list makes 21 of its 28 calls to describe. With them in the work counts, a change to the
  describe would read as a change to the queries. `pg`'s waits for a pooled connection are apart too (`dbAcquires`,
  `dbAcquireMs`): on a warm pool they are near zero, and a new connection's TLS handshake is `pg`'s cold cost.
  `dbWallMs` is the time any database call was in flight. It is less than the sum of the three when calls overlap
  (`Promise.all` over reads), so the sum and the wall time are both on the line. A request that waits for a describe
  another request is making (#1230 shares them) makes no call, so the wait is in `dbWallMs` and in no count.
- **Next exposes the route pattern publicly only through OpenTelemetry.** Next sets `next.route` as an attribute of its
  root span, for pages and route handlers alike. But it creates those spans only while OpenTelemetry is enabled, a tracer
  provider registered (`isOpenTelemetryEnabled` in `next/dist/server/lib/trace/tracer.js`), and Sentry registers its own provider where it is
  on. Registering a provider just to read one attribute would conflict with Sentry's. Without OpenTelemetry, the route is
  on Next's own record of each request: `match.definition.pathname` under `Symbol.for('NextInternalRequestMeta')`
  (`next/dist/server/request-meta`). Next keeps it for pages and route handlers alike, as a pattern
  (`/[locale]/dashboard`, `/api/items/[id]`), with route groups dropped. The line reads only that field, when the
  response closes, and writes `null` where Next matched nothing. It never reads the path or the query string. The tests
  set the route through Next's own `addRequestMeta`, typed by Next's `RouteMatch`: a Next that renames the symbol fails
  them, and one that renames the `match` key or the `pathname` field fails the typecheck. A production build of the starter, served by `sssb serve-standalone` as Lambda
  serves it, showed the patterns for a page and a route handler (below).
- **The database is timed at SSSB's drivers, never Kysely's `log` hook**, which misses begin and commit (half of a warm
  read's calls) and folds a describe into its query. The Data API is timed at the dialect's `call()`, which every
  command passes through; a describe's calls say so. `pg` is timed by a wrapper over its pool (`timedPool` in
  `adapters/real/db.ts`), around `connect()` and each `query()`, `begin` and `commit` among them. The wrapper creates
  one object per client, so Kysely's map from client to connection still finds it. Both call the internal probe,
  `observability/request-timing-probe.ts`, which does nothing until the line is started. The probe reaches the line
  through `globalThis` under a registered symbol, because Next bundles the instrumentation hook apart from the routes,
  so the module that starts the line and the probe a driver loads can be two copies. The dialect's change is a wrapper
  around `call()` and a `kind` its describe passes, so the describe rewrite (#1230) carries it over.
- **Each call counts against the request current when it starts, whatever context its answer arrives in.** A pooled
  connection's socket keeps the async context of the request that opened it, so attribution by the answer's context
  would charge a later request's calls to the first one. The test shows that trap: its fake client answers in the
  first request's context. For outbound HTTP the call starts at `http.client.request.created`, which Node publishes in
  the caller's context (seen on Node 22.23 and 24.21, the line `SssbApp`'s `nodejs22.x` runs). `http.client.request.start` fires only once a
  socket is assigned, possibly one another request freed, so it stands in only where `created` never fired. For
  `fetch`, the call starts at `undici:request:create`. Each call's end is kept on a `WeakMap` keyed by its request
  object.
- **An outbound call ends with its response's body.** `http.client.response.finish` fires once the headers are read, so
  a `node:http` call (the AWS SDK's S3 calls among them) ends at its response's `end` or `close`, as a fetch's ends at
  `undici:request:trailers`. A response with no body (HEAD, 204, 304, `content-length: 0`) ends at its headers, since
  its stream may never end unless someone reads it. An upgrade, a CONNECT, and a body nobody reads end with their
  request instead: listening for `'upgrade'` on the request would change what Node does with its socket.
- **Cold is a routed request that started before any routed response had closed.** The Lambda Web Adapter's readiness
  check (an HTTP `GET /` by default, which `SssbApp` does not change) reaches the server before the first invocation,
  and in the starter `/` is the proxy's locale redirect, which Next routes nowhere (the production run below). Were
  the first request the cold one, the check would take `cold: true` from the invocation that paid for the cold start.
  So a request routed nowhere is never cold and warms nothing, the first invocation's routed request is the cold one,
  and two that start together are both cold. An app whose `/` Next routes loses its cold line to the check. A request
  that arrives before `register()` has run is not timed at all.
- **A request is entered with `AsyncLocalStorage.enterWith` from `http.server.request.start`.** Node publishes that
  channel synchronously, just before it emits `'request'`, so the handler and everything it awaits inherit the record.
  On a keep-alive socket the next request enters its own. A record is closed when its response closes. After that, a
  call in its context counts nowhere, though the call still runs. `after()` work, a job's continuation and a timer that
  outlives the response are not on the line, and a call still in flight when the response ends is counted up to then.
- **Outbound buckets by host.** Clerk's hosts (`*.clerk.com`, `*.clerk.accounts.dev`) are the identity provider. A
  `.amazonaws.com` host with an `s3` or `s3-` label is storage. The Data API's `rds-data` host is skipped, since the
  dialect has timed it. Everything else is other: Secrets Manager, the LLM, mail, Sentry's own ingest. A Data API
  reached through a custom endpoint would be counted twice, once in `db*` and once in `other*`. The host is read label
  by label, never by a pattern that could backtrack, and is not written to the line.
- **Every listener catches its own errors.** A throw in a diagnostics channel subscriber reaches Node as an uncaught
  exception. The writer's failure is caught the same way, and the probe never throws into the call it times. The tests
  publish malformed messages on every channel and make the writer throw, then expect no uncaught exception and a server
  that still answers, and they hand the probe a hub that throws, under which the call still runs once. With the
  listeners', the writer's or the probe's guard removed, they go red.
- **Flat fields, milliseconds to a tenth, a version.** `v: 1` lets a later field change say so. Flat names keep a
  CloudWatch metric filter (`$.dbWallMs`) and a Logs Insights query plain. `method`, `status`, `cold` and `aborted`
  are on the line. Nothing else from the request is: no host, no user, no tenant, no header.
- **Left out: `SssbApp`'s metric filter.** A filter is a few lines, but which metrics, and whether `route` is a
  dimension, is a design question, since each route would be a custom metric of its own. It is safeinsights/sssb#1241.

## Seen on a production build

On 2026-12-27 a temporary `src/instrumentation.ts` turned the line on in the starter, which was then built with
`pnpm build:e2e` (Next 16.5.3, simulated mode) and served with `pnpm start:e2e` (`sssb serve-standalone`). The file
was removed after the run, and nothing of it is committed. Requests with ids and query strings in them gave these
routes:

| Request                                   | `route`                  | `status` |
| ----------------------------------------- | ------------------------ | -------- |
| `GET /en`                                 | `/[locale]`              | 200      |
| `GET /api/items?cursor=abc`               | `/api/items`             | 401      |
| `GET /api/notifications`                  | `/api/notifications`     | 401      |
| `PUT /api/org/members/abc123?x=1`         | `/api/org/members/[id]`  | 401      |
| `GET /en/sign-in?returnTo=%2Fsecret`      | `/_not-found`            | 404      |
| `GET /` and `GET /nope/xyz?token=hunter2` | `null` (the proxy's 307) | 307      |

No line held a path, an id or a query string. Simulated mode runs the fake database, which the probe does not time,
so every `db*` field read 0. The database buckets are pinned by the unit tests, and on AWS they are the next slices'
to read.
