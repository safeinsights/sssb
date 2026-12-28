# A server loads the kit more than once, so its caches and notices live on the process

2026-12-27 · `fix/process-wide-state` · safeinsights/sssb#1252

An adopter's server logged a once-per-process line twice, and its first page after its first API request paid the cold
cost again. Both follow from one fact: Next's bundler, Turbopack, loads the kit for pages and again for route
handlers in one server process.

## The proof

A temporary probe gave `adapters/index.ts` and `db/session-org.ts` a random id as each module loaded, and logged it on
every use. The starter on Next 16.5.3, in simulated mode, was signed in and asked for `/api/items`, `/en/dashboard`,
`/en/org`, `/api/notifications` and `/api/items` again, in one process:

| Server                                                                    | Ids | Pages and route handlers                                                                                 |
| ------------------------------------------------------------------------- | --- | -------------------------------------------------------------------------------------------------------- |
| `next build` (Turbopack, the default), its standalone `server.js` in Node | 2   | One each: `.next/server/chunks/ssr/[turbopack]_runtime.js`, `.next/server/chunks/[turbopack]_runtime.js` |
| `next dev` (Turbopack)                                                    | 2   | One each, from the same two runtimes under `.next/dev`                                                   |
| `next build --webpack`, its standalone `server.js`                        | 1   | One runtime, `.next/server/webpack-runtime.js`                                                           |

So it is the bundler: Turbopack emits a runtime, with a module cache of its own, for pages and another for route
handlers. The standalone output only copies those files, `next dev` has no standalone output and does the same, and the
runs had no Lambda or adapter in them. A request is served by one copy from start to end: each page, and each route
handler, noted and checked its rows in its own. (The proxy, which a request passes first, has a small copy of its own,
with neither of the probed modules in it.) Which mode the registry runs in plays no part in how the bundler
splits it. A deployment itself was not probed.

## The decision

`core/process-state.ts` keeps a value once per process: `processState(name, init)`, on `globalThis` under
`Symbol.for('sssb:<name>:v<n>')`. The version is in the name, so a change to a value's shape takes a new key.

- **Only plain data is shared, and promises of work under way that never reject and answer nothing; never a port.** Sharing the registry's ports would have fixed everything at once, and
  broken more: a port carries its copy's error classes (`instanceof` in `withPortErrors`), React's `cache`, and
  `next/headers`, and one built by the route handlers' copy would run with those inside a page. So each copy keeps its own code
  and handles, and they remember in the same maps.
- **What decides access is not shared**, though it could be. A shared entry can be written by any code in the process
  that knows the symbol's name. In what is shared, the worst that does is a call too many, a line or an audit row too few,
  or an invitee left without a team for longer: never access. Code in the process could already write to the database.

### Shared

| State                                                                                                        | Where                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sessions written to the trail, declined, in flight, the pause, the clock-skew notice                         | `adapters/sign-in-audit.ts`                                                                                                                                                                                             |
| Sightings, failures, writes in order and in flight, the pause, and the hashes' key                           | `adapters/people-directory.ts`                                                                                                                                                                                          |
| A count that moves when a simulated world closes or is replaced, at which both forget (two, by hand, before) | `adapters/world-epoch.ts`                                                                                                                                                                                               |
| Refused bindings recorded, ambiguous invitees said, invitees with no tenant to write                         | `adapters/configured-auth.ts`                                                                                                                                                                                           |
| Clerk's reverification check, and the accounts said to be invited again                                      | `adapters/real/clerk-reverification.ts`, `adapters/real/auth.ts`                                                                                                                                                        |
| Refused tokens recorded, and the counts behind the two lines a minute                                        | `server-lib/failed-sign-ins.ts`                                                                                                                                                                                         |
| Tokens the member list still names, and the missing-account-check notice                                     | `server-lib/personal-tokens.ts`                                                                                                                                                                                         |
| Once-per-process notices                                                                                     | `authz/authorize.ts`, `adapters/index.ts` (no erasure log), `adapters/server-seam.ts`, `adapters/dev-host.ts`, `server-lib/audit-list.ts`, `server-lib/notify.ts`, `inbound-email/intake.ts`, `service-auth/mailgun.ts` |

The Data API dialect's parameter types and its describes in flight are safeinsights/sssb#1230's, which puts them on
`globalThis` itself. Until it lands, a first page after a first API request still repeats the type lookups. (It landed
later the same day: `rds-data-dialect.ts`.)

Measured on the same production build, with a line logged at each write and a switch that made the state each copy's
again: without sharing, `/api/items` wrote the sign-in and the sighting and `/en/dashboard` wrote both again; with it,
`/en/dashboard` wrote neither. The second sign-in was a transaction the unique index turned away. A refused binding has
no such index, so its second write was a second audit row.

### Each copy's own, and why

- **The rows `authorize` checks an org id against** (`db/session-org.ts`: `orgs`, `current`, `tenants`). Sharing them is
  not needed: the copy that resolves a request's session reads its slugs, looks its org up and authorizes it. It would not
  let a wrong id through either, since a fact is a row some lookup read. But it would put what `authorize` trusts under
  a name anyone can write to, and it would hide a route that leans on another request's read (an id from
  `unstable_cache`) for longer. So "the process", in that module, means this copy,
  and the refusal's log line and the guide now say that pages and route handlers count their reads apart.
- **A session's kept team** (the `WeakMap` keyed by the `AuthUser`, safeinsights/sssb#1232): of one request. The count
  of the kit's org writes that drops it was already the process's, and stays so.
- **"No second factor required of this person"** (`uncoveredUntil`, `uncoveredAt` in `server-lib/personal-tokens.ts`),
  **a slug's organization id at Clerk** (`recentOrgIds` in `adapters/real/auth.ts`, ten seconds), and **the scopes the
  audit list minted** (`db/audit-list-scope.ts`): access rests on each. Two copies ask the provider at most twice.
- **Handles and code**: the ports and strategies, the `built` maps keyed by a database handle, the replay's scan plans
  (keyed the same way, and only the tick reads them), the replay stores (a deployment's claims are in the
  database, but for the deprecated `verifyMailgunWebhook`'s), the
  server seam's loaded module, React's per-render `cache`s, the `AsyncLocalStorage`s, the Data API's wait for a resuming
  cluster, and the erasure log's key, a secret only the tick and routes read. The `Intl` formatters `core/time-zone.ts`
  keeps are cheap to make twice.
- **What the app's files make**: the composed catalogs (`i18n/request.ts`) and the emails' brand. On `globalThis` an
  edited message would not show under `next dev`, since a hot reload replaces the module and not the global (reasoned, not
  run).
- **The simulated world's own** (catch stores' counters, the reset queue, the hosted demo's compose queue, the loud
  banner for fake adapters in a production build): no deployment has them, and only the Simulator's route reaches the
  two queues. What needed sharing there (the database, the second-factor queue, the world's size) already is.

## What it costs

- Under `next dev` this memory outlives a hot reload. A notice already said is not said again when the same mistake comes
  back, and a person the app's `peopleDirectoryRecords` declined or threw for is asked again after five minutes, where
  a reload of the recorder's module began afresh.
- In one Vitest file, `vi.resetModules()` no longer starts a notice or one of these memories afresh; a file of its own
  does, under Vitest's default isolation. The kit's own tests call `forgetProcessState()`. Closing the simulated
  database (`closeFakeDb`) now makes both recorders forget, so a second world in one process is written afresh.
- Left: with `DATABASE_TRANSPORT=pg` each copy still opens a pool of its own, so a server may hold twice the pool's
  five connections and handshakes twice. A pool is a handle, not data (safeinsights/sssb#1253).

## Addendum, 2026-12-28

The pool left above is now one per server: the raw pool alone is shared (safeinsights/sssb#1253,
`docs/decisions/2026-12-28-one-pg-pool-per-server.md`).
