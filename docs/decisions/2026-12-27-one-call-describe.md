# One call to describe a Data API statement, none where it casts its parameters

2026-12-27 · `feat/one-call-describe` · safeinsights/sssb#1230, safeinsights/sssb#1234

The RDS Data API driver asks Postgres for a statement's parameter types the first time a server sends it: three calls
inside a transaction, five outside. Those were most of a cold request's calls. Calls per request, counted by the new
budget test on the contract suite's emulator, before this change and after it:

| Request                      | Cold before | Cold now | Warm (unchanged) |
| ---------------------------- | ----------: | -------: | ---------------: |
| A list                       |          16 |        7 |                5 |
| A create, with its audit row |          20 |        9 |                6 |
| The bell's feed              |          20 |        9 |                6 |
| A session's first sighting   |          26 |       12 |                9 |
| The list, four at once       |          64 |       25 |               20 |

The one-call read of the same day (`2026-12-27-one-call-tenant-read.md`) lowers the three reads again: a list to 3 and 2, the
bell's feed to 4 and 3, four lists at once to 9 and 8.

"Before" is after safeinsights/sssb#1232, so it is lower than the counts in the issues. No AWS timing was taken here. An
adopter's sandbox on the Data API, on 0.40.3, gives the scale (safeinsights/sssb#1230): a call takes 32 ms on a warm server,
and 45 ms while types are looked up. A screen's data there is 12 to 22 calls warm (422 to 768 ms), and a first request on a
new or idle server 58 to 82 calls (1.8 to 3.2 s).

## The describe

- **`public.sssb_describe` (migration 0047) does the three statements in one**, inside a transaction or outside one. It
  is an invoker function with no settings, which switches no role, so the RLS coverage check passes it unchanged. It
  must run as `app_user`, since `withTenant`'s statements are described there. So everyone may execute it, and it gives a
  caller nothing PREPARE does not.
- **It refuses any text with a semicolon**, in a literal too, because PL/pgSQL's `EXECUTE` runs every statement in its
  string. The driver keeps the three calls for such a text. Telling a harmless semicolon from the other kind in SQL
  would be a second scanner to get right, and Kysely writes none.
- **The driver never calls, from inside a transaction, a function it has not seen**, since a failed call would abort it. It
  asks first, once per server, whether the function is there and whether it may call it. So a server deployed before its
  migration works, in the three calls, and looks again five minutes later. The migration grants EXECUTE to `app_user` by
  name, so revoking PUBLIC's changes nothing for `withTenant`. The cost that is left is a failed transaction, on a server that has used the function and
  then cannot: when the database loses it (a migration taken back), and when a transaction switches to a role that may not
  call it, though the login may. Once a role in a
  transaction has been refused, the driver asks the catalog before each new statement in one, whichever role it has, so
  only the first is lost.
- **The SQL that names the types is written once** (`packages/kit/src/db/describe-sql.ts`), for the three calls, this function
  and the one-call read to come (safeinsights/sssb#1233). It is frozen once released, since an applied migration holds it. Every function, type
  and operator in it is `pg_catalog`'s by name, because it runs under the caller's `search_path`.

## Types read from the statement

- **A parameter that every use casts to one built-in type is not asked about.** A small tokenizer reads the casts, and
  anything but a bare built-in name (a length or `[]` allowed) is asked: quoted and schema-qualified names, domains, types of
  two words. A test holds each name it reads to what Postgres infers for it.
- **Cast here:** `withTenant`'s scope, the tenant and team lookups, and the auth port's binding read. Other statements
  of the kit's cost one call per server each, and are left.
- **A cast hid a guarantee, so a call was added back.** `BeginTransaction` can be sent again when a resuming cluster
  throttles it, and a statement cannot. The describe used to open with one, so a request that began with a lookup waited out a
  resume. A statement with nothing to ask would now fail at once there. So outside a transaction, when the database has not
  answered this server for five minutes (Aurora's shortest auto-pause delay), such a statement is preceded by one call
  that can be sent again. It asks whether the function is there, which the next describe needs anyway. It is one of the cold
  list's 7 calls. Refused: sending a throttled `SELECT` again, since a select can call a function that writes.

## Sharing a describe in flight

- **Only outside a transaction**, only an answer, never a failure. Whoever waited on a call that failed makes its own, within
  the wait for a paused cluster it has already begun: 18 seconds in all, not 36. It waits on another's call for five seconds
  at most, since a process frozen mid-call may leave one that never answers. Those who give up together ask once between them.
- **A transaction never waits on a describe outside it.** It may hold the lock that describe is waiting for (`LOCK TABLE`,
  a migration's `ALTER`), and Postgres cannot see a wait inside the server, so both would hang. Waiting would also save
  no time, now that a describe is one call. So four cold lists at once make 4 describes of the list, not the 1 the
  issue's arithmetic hoped for: 3 more calls, side by side, on a new server only. The chain a person waits for is the same.
- **A transaction that may have changed the schema keeps to itself.** It neither reads the driver's cache nor adds to it,
  and forgets what it learned at each such statement. Before this, a migration that retyped a column and then wrote to it
  could send the old type. "May have changed" is any leading keyword not known to be harmless, and the migrator counts
  from its lock on. A `SELECT` of a function that alters a table is not seen. When such a transaction commits, or such a
  statement runs outside one, the process forgets every type it held, and an answer still on its way is not kept.
- **So does one whose names mean something else, or that holds a table's lock**: a statement that names or resets
  `search_path`, a `LOCK` or `TRUNCATE`, a `ROLLBACK TO`. These change nothing for anyone else, so the process forgets nothing.
- **The price:** the migrator describes its bookkeeping insert again after each migration, three calls each. On a fresh
  database that is about 150 more calls, once.

## What the driver learns is the process's

It is kept on `globalThis`, by cluster, secret and database. A server build may hold SSSB's modules twice, one copy for
pages and one for route handlers (safeinsights/sssb#1252, likely and not yet proven), and each copy would ask for every
type again. It holds SQL texts and type names, never a parameter's value, a session or a tenant. A cold measure in the
harness, which wants a driver that knows nothing, uses a secret of its own.

## The five-minute cache is left as it is

A miss now costs one call, so a longer life would save little, and the silent window it bounds (ADR-0002) is real.

## The budgets, and the harness apps get

safeinsights/sssb#1234 left two questions open:

- **Exact budgets, not ceilings.** The counts are deterministic, and headroom would hide the first call someone adds.
  A saving fails the test too, so it is written down in the PR that makes it.
- **The helper hands over a db port and mocks nothing.** `emulatedDataApi` (`@sssb/kit/testing/contract`) gives an object
  a test passes to its own mock of the registry. Which module hands a route its database, and who is signed in, differ
  by app. The port is one object for the whole file, and a cold measure swaps the driver behind it.
- **`chain` is read from the calls**, not from wall time over the delay: a call's place is one more than the deepest call
  that had ended when it started. Each call takes at least 25 ms, long beside what a request does between calls.
- The showcase's `tests/contract/data-api-cost.test.ts` is the worked example, on a route handler.

## Left

- Deriving types from the schema (safeinsights/sssb#1230's first idea) would save about one call per new statement on
  a cold server. It waits for the timing line to show cold starts that need it.
- The one-call read (safeinsights/sssb#1233) describes for itself and will not use this driver's cache
  (`docs/decisions/2026-12-27-describing-tenant-read-spike.md`). After it, this describe serves writes, statements inside
  a transaction, and the lookups.

**Since then (2026-12-29):** the writes that ride in an app's own changes are cast too
(`docs/decisions/2026-12-29-kit-writes-ask-no-types.md`, which lists the ones left).
