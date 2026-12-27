# The one-call tenant read describes its own statement

2026-12-27 · `spike/describing-tenant-read` · safeinsights/sssb#1238, safeinsights/sssb#1233, safeinsights/sssb#1230

**Decision: build the one-call tenant read (#1233) as a function that describes its statement and runs it in the same
call.** The one-call describe (#1230) is still built, for everything that is not that read. This was a spike: no
function, migration or change to `withTenant` ships with it. Its prototype and its proofs are
`packages/kit/src/adapters/real/describing-read.contract.test.ts`, a contract test over a database of its own. Delete
that file when #1233's function and proofs land. The numbers below are what that file recorded on embedded Postgres 18
and through the RDS Data API emulator, on 2026-12-27, at 0.40.3.

## What the prototype is

One invoker function, `sssb_spike_read(p_tenant uuid, p_sql text, p_params jsonb)`. It is VOLATILE, because PREPARE is
refused in a STABLE function. Its settings are `role = app_user`, `app.current_tenant = ''` and `sssb.read_params = ''`,
which Postgres restores when the call ends. EXECUTE on it is revoked from PUBLIC. In one statement it does this:

1. makes the rest of the transaction read-only (`transaction_read_only`), as the body's first statement;
2. refuses a text with a semicolon, and parameters that are not a jsonb array;
3. sets the tenant and the parameters transaction-locally;
4. PREPAREs the app's text, unchanged, to learn its result types and so its column count, then DEALLOCATEs it;
5. PREPAREs a wrapper around the text. The wrapper returns each row as a jsonb array of each value's text output form
   by position, and returns the column names on the first row;
6. returns a header row (the parameter types, and the result type OIDs), then the rows;
7. DEALLOCATEs the wrapper. On any error, a cancel or a statement timeout included, it DEALLOCATEs whatever it prepared
   and re-raises.

The client sends the Kysely text as it is, with the values as text in a jsonb array, and decodes each value by its
result type's OID with node-postgres's own text parsers (the kit's rule for `date` included).

## The answers to #1238

**1. It works.** On the emulator, one call returned the tenant's page of 21 rows. The same read naming another
tenant's team returned 0 rows, and with no tenant it returned 0 rows and no error. Postgres inferred
`uuid`, `timestamp with time zone` and `bigint` for the page's three placeholders. The decoded rows equal today's
`withTenant` rows on `pg`. A type battery equals the `pg` driver's rows value for value on both transports:

- `bigint` past 2^53 (`9007199254740993`), sent and returned;
- `numeric` `1.10`, `date`, `timestamptz`, `bytea`, `uuid`, `jsonb`, `interval`;
- `bool`, `inet` and `char(4)`;
- `NaN` and `-Infinity`;
- `text[]` with a NULL and a quoted element, and `int[]`;
- a NULL column, and a NULL parameter.

Two columns with one name come back as two values by position. The client then keeps the last, as node-postgres does.

Three details had to be right for that:

- The wrapper writes each value with `format('%s', …)`, which calls the type's output function. `::text` does not for
  every type: `true::text` is `true` where the wire gives `t`, an `inet` gains `/32`, and `char(4)` loses its padding.
- EXECUTE of a prepared statement is a utility command, which takes no `USING` parameters ("there is no parameter
  $1"). So each argument reads its value from the transaction-local `sssb.read_params` and casts it to the described
  type. A value never enters any SQL text, and the EXECUTE's text is the same for every call of a shape.
- `pg_prepared_statements.result_types` exists from Postgres 16. `SssbApp` deploys Aurora PostgreSQL 16.10, so 16 is
  the floor this design needs.

**2. What it costs.**

| Path                      | Data API calls, cold | Data API calls, warm |
| ------------------------- | -------------------: | -------------------: |
| Today's `withTenant` read |                   10 |                    4 |
| The describing function   |                    1 |                    1 |

On the `pg` driver (p50 over 2,000 runs on a loopback, with other test runs loading the machine):

| What runs                                              | p50 (ms) |
| ------------------------------------------------------ | -------: |
| `withTenant` read, today                               |    0.366 |
| `BEGIN READ ONLY`, scope, read, `COMMIT`               |    0.354 |
| The study's plain function (no describe)               |    0.224 |
| The describing function                                |    0.442 |
| The describing function, without its exception handler |    0.394 |

So describing inside the function costs about 0.2 ms of server time per read. On the Data API, where a call costs tens
of milliseconds, that is noise. On `pg` it is a loss, which is why `pg` and pglite keep `BEGIN READ ONLY` (S2 of the
review) and never call the function.

**3. Nothing survives the call.** On the emulator with no reset and one connection, the session was checked after a
success and after four failures:

- a runtime error after both PREPAREs (`division by zero`);
- a PREPARE that fails (`column "nope" does not exist`);
- a semicolon;
- the wrong number of parameters.

After each, the role was the login's, the tenant was empty, `transaction_read_only` was off, and no prepared statement
was left. `pg` on one connection gave the same after a success, an error and a statement timeout.

The control shows why the exception handler is needed. Without it, a runtime error left the wrapper prepared on the
connection. A prepared statement is session state that no rollback removes. The Data API's reset between calls would
hide such a leak, but a `pg` pool, or a reset that does not happen, would not. The handler catches `query_canceled`
too, which `WHEN OTHERS` does not.

**4. Which of #1233's conditions change.**

- **Unchanged: the revoke and the catalog pin, with no exception to the RLS coverage check.** The unchanged check
  reported nothing for the revoked function. Granting EXECUTE to PUBLIC made it fail with one line naming the function
  "whose settings switch its role". The pin now holds `provolatile = 'v'` and three settings, `sssb.read_params`
  included.
- **Stronger: `transaction_read_only` first.** A VOLATILE function loses STABLE's own refusals, so this line is now the
  only write barrier. With it, these were refused: a function that writes, `nextval`, `FOR UPDATE`, a modifying CTE,
  turning read-only off, and an `INSERT … RETURNING` as the read. The control without the line let the writing
  function write. Advisory locks and `pg_notify` still run, as the review found.
- **Stronger: refusal inside a transaction.** Called inside an open transaction of the login, the function restored
  the tenant but left the rest of the transaction read-only, and a later INSERT failed. `transaction_read_only` cannot
  be set in a function's settings. So the dialect must refuse the path while a transaction is open, and `app_user`
  (anything inside `withTenant`) cannot call it: "permission denied for function".
- **Unchanged: `app.current_tenant = ''` in the settings.**
- **Unchanged in kind: the trust model.** The text is the app's own code. It is now also embedded in a wrapper, and a
  text that breaks the wrapper's parentheses misleads only itself. Values are safer than in the plain form: they never
  enter SQL text.
- **Engine parity grows.** `pg` and pglite run `BEGIN READ ONLY`. They must refuse what the function refuses: a text
  with a semicolon, and a statement that returns no rows. A PREPARE's error is the statement's own error (`column
"nope" does not exist`), so error parity is kept.
- **New, from the Fable review of the prototype**, each with a case in the test:
    - the wrapper's aliases are named from the call's random id, so a column named `o` or `q` cannot capture them;
    - the app's text is followed by a newline, so a trailing `--` comment cannot swallow the wrapper;
    - SQL NULL parameters are refused, since they would skip the count check and bind every parameter as NULL;
    - every operator and type in the body is qualified with `pg_catalog`. The function cannot pin `search_path`, because
      the app's text resolves its own names through it.
- **New: two limits to state.**
    - Row order depends on Postgres not reordering a subquery under a projection and a lateral. That holds in practice,
      and SQL does not promise it. The plain form's wrapper depends on the same.
    - A read with no rows returns no column names. Kysely needs none then.

## The two open questions

- **Is a client-side type cache still worth keeping for the read path?** No. The function describes on every call, and
  the call count is 1 cold or warm. A cache could only save the server's 0.2 ms, at the cost of the stale-type window
  that `TYPE_CACHE_TTL_MS` bounds today. The read path then has no such window at all.
- **Does PREPARE's name collide under concurrency?** No:
    - each call names its statements from `gen_random_uuid()`;
    - a session runs one statement at a time;
    - a read cannot call the function again, since it runs as `app_user`, which holds no EXECUTE;
    - 32 calls at once over 4 connections all returned their pages and left no prepared statement on any connection.

    The review suggested a further hardening, worth taking when #1233 is built: a fixed name, with any leftover
    deallocated on entry, so a leak heals on the next call.

## Why the describing form, and what it means for #1230 (B1)

With #1230 alone, the plain function makes a cold read 2 calls and a warm one 1. The describing function makes both 1,
and it removes three things the plain form needs:

- a client-side rewrite of `$n` into `($1->>n)::type`, a tokenizer the review flagged;
- a type cache on the read path, and its stale window;
- a separate describe of the result types, which decoding by type needs (S3).

The describe moves into the database, where Postgres's own parser does it. The price is a longer function body to pin,
and 0.2 ms of server time.

For B1, building #1230 next, this changes the scope and not the design:

- **#1230 is still needed.** Everything that is not a read-only tenant read outside a transaction describes on the
  client: writes, statements inside `withTenant` (the scope statement among them), the binding read, and the slug
  lookups, which read `tenants` and `organizations` as the login, not as `app_user`. Its one-call describe and the
  cast skip keep their value there.
- **Its in-flight sharing is worth less.** Concurrent cold reads no longer describe on the client, so sharing matters
  only for those other statements.
- **Share the SQL.** #1230's describe function and #1233's read function run the same PREPARE and the same walk of
  domains to their base type (`format_type(oid, -1)`). B1 should write that walk once, in the same form, so #1233
  reuses it and both pins hold one shape.
- **No rewrite for the read path.** B1 needs to build nothing that turns `$n` into a jsonb lookup.

## Follow-ups

None filed: each item above belongs to #1233 or #1230, whose comments carry it.
