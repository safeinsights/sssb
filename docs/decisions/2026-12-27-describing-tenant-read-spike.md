# The one-call tenant read describes its own statement

2026-12-27 · `spike/describing-tenant-read` · safeinsights/sssb#1238, safeinsights/sssb#1233, safeinsights/sssb#1230

**Decision: build the one-call tenant read (#1233) as a function that describes its statement and runs it in the same
call.** The one-call describe (#1230) is still built, for every statement that is not that read. This was a spike: no
function, migration or change to `withTenant` ships with it.

Its prototype and its proofs are `packages/kit/src/adapters/real/describing-read.contract.test.ts`, a contract test over
a database of its own. Delete that file when #1233's function and proofs land. The numbers below are what that file
recorded on embedded Postgres 18 and through the RDS Data API emulator, on 2026-12-27, at 0.40.3. Two reviews of the
prototype are recorded here, not on the issues:

- an independent review of its SQL (on Fable), whose fixes the prototype carries;
- a review of the test as a test (on Opus), which pinned what each case proves.

## What the prototype is

One invoker function, `sssb_spike_read(p_tenant uuid, p_sql text, p_params jsonb)`. It is VOLATILE, because PREPARE is
refused in a STABLE function (#1238's probe). Its settings are `role = app_user`, `app.current_tenant = ''` and
`sssb.read_params = ''`, which Postgres restores when the call ends. EXECUTE on it is revoked from PUBLIC. In one
statement it does this:

1. makes the rest of the transaction read-only (`transaction_read_only`), as the body's first statement;
2. refuses a text with a semicolon, and parameters that are not a jsonb array;
3. sets the tenant and the parameters transaction-locally;
4. PREPAREs the app's text, unchanged, to learn its result types and so its column count, then DEALLOCATEs it, and
   walks each result domain to its base type;
5. PREPAREs a wrapper around the text. The wrapper returns each row as a jsonb array of each value's text output form
   by position, and returns the column names on the first row;
6. returns a header row (the parameter types, and the result type OIDs), then the rows;
7. DEALLOCATEs the wrapper. On any error, a cancel or a statement timeout included, it DEALLOCATEs whatever it prepared
   and re-raises.

The client sends the Kysely text as it is, with the values as text in a jsonb array, and decodes each value by its
result type's OID with node-postgres's own text parsers (the kit's rule for `date` included).

## The answers to #1238

**1. It works.** On the emulator, one call returned the tenant's page of 21 rows. The same read naming another
tenant's team returned 0 rows, and with no tenant it returned 0 rows and no error. Postgres inferred `uuid`,
`timestamp with time zone` and `bigint` for the page's three placeholders. The decoded rows equal today's `withTenant`
rows on `pg`. A type battery equals the `pg` driver's rows value for value, on both transports:

- `bigint` past 2^53 (`9007199254740993`), sent and returned, and one inferred from `$2 + 0::bigint`;
- `numeric` `1.10`, finite `float8`, `NaN` and `-Infinity`;
- `date`, `time`, `timestamp`, `timestamptz` and `interval`;
- `bytea`, `uuid`, `jsonb`, `bool`, `inet` and `char(4)`;
- `text[]` with a NULL and a quoted element, and `int[]`;
- result columns of domains over `int4`, `bool`, `jsonb` and `date`, and a domain parameter;
- a NULL column, and a NULL parameter.

Two columns with one name come back as two values by position. The client then keeps the last, as node-postgres does.

Four details had to be right for that:

- The wrapper writes each value with `format('%s', …)`, which calls the type's output function. `::text` does not for
  every type, and the test shows three: `true::text` is `true` where the wire gives `t`, an `inet` gains `/32`, and
  `char(4)` loses its padding.
- A domain's result column is decoded as its base type, which is what the wire protocol names it.
  `pg_prepared_statements.result_types` gives the domain's own OID, which node-postgres has no parser for, so the
  function walks it down. The review of the test found this gap.
- EXECUTE of a prepared statement is a utility command, which takes no `USING` parameters. The spike's first run,
  which passed them that way, failed with "there is no parameter $1". So each argument reads its value from the
  transaction-local `sssb.read_params` and casts it to the described type, by its schema-qualified name. No value
  enters any SQL text.
- `pg_prepared_statements.result_types` exists from Postgres 16. `SssbApp` deploys Aurora PostgreSQL 16.10, so 16 is
  the floor this design needs.

**2. What it costs.**

| Path                      | Data API calls, cold | Data API calls, warm |
| ------------------------- | -------------------: | -------------------: |
| Today's `withTenant` read |                   10 |                    4 |
| The describing function   |                    1 |                    1 |

Today's two are measured. The function's 1 holds by construction: the client makes one call and caches nothing, so
cold and warm are the same call.

On the `pg` driver, the p50 of 2,000 runs on a loopback, with the cases interleaved:

| What runs                                              | p50 (ms) |
| ------------------------------------------------------ | -------: |
| `withTenant` read, today                               |    0.555 |
| `BEGIN READ ONLY`, scope, read, `COMMIT`               |    0.541 |
| The study's plain function (no describe)               |    0.286 |
| The describing function                                |    0.415 |
| The describing function, without its exception handler |    0.411 |

So describing inside the function adds about 0.13 ms of round-trip time on a loopback to the plain function, and the
exception handler adds almost nothing. A Data API call is estimated at tens of milliseconds (the study's 50 ms
assumption; this spike measured no Data API latency), so the describe's cost is small there. `pg` and pglite keep
`BEGIN READ ONLY` (S2 of #1233's review) and never call the function.

**3. Nothing survives the call.** On the emulator with no reset and one connection, the session was read after a
success and after five failures, each pinned to its own error:

- a runtime error after both PREPAREs (`division by zero`);
- a PREPARE that fails (`column "nope" does not exist`);
- a semicolon;
- the wrong number of parameters;
- a statement with no result columns.

After each, the role was the login's and no prepared statement was left. In autocommit the tenant and
`transaction_read_only` end with the statement's own transaction whatever the function does, so those two columns
prove nothing there. Only the runtime error and the parameter count fail after a PREPARE has succeeded, so only they
give the exception handler something to remove. Inside one open transaction, where the columns do carry evidence, the
role and the tenant were restored when the function returned (point 4). On `pg` with one connection, a success, a
`division by zero` and a statement timeout each left the login's role and no prepared statement.

The control shows why the exception handler is needed. Without it, a runtime error left the wrapper prepared on the
connection. A prepared statement is session state that no rollback removes. The Data API's reset between calls would
hide such a leak, but a `pg` pool, or a reset that does not happen, would not. The handler catches `query_canceled`
too, which `WHEN OTHERS` does not.

**4. Which of #1233's conditions change.**

- **Unchanged: the revoke and the catalog pin, with no exception to the RLS coverage check.** The unchanged check
  reported nothing for the revoked function. Granting EXECUTE to PUBLIC made it fail with one line naming the function
  "whose settings switch its role". The pin now holds `provolatile = 'v'` and three settings, `sssb.read_params`
  included.
- **Stronger: `transaction_read_only` first.** A VOLATILE function loses STABLE's own refusals, so this line is the
  only barrier to four of six writes. The read-only line refused a function that writes, `nextval`, `FOR UPDATE` and
  turning read-only off. The wrapper's subquery refused the other two: a modifying CTE, and an `INSERT … RETURNING` as
  the read. The control without the line let those four run, and the wrapper still refused the other two. Advisory
  locks and `pg_notify` still run, as #1238's probes found; this spike did not retest them.
- **Stronger: refusal inside a transaction.** Called inside an open transaction of the login, the function restored
  the role and the tenant, but left the rest of the transaction read-only, and a later INSERT failed.
  `transaction_read_only` cannot be set in a function's settings (Postgres refuses it: "cannot be set locally in
  functions"). So the dialect must refuse the path while a transaction is open. `app_user`, and so anything inside
  `withTenant`, cannot call the function: "permission denied for function".
- **Unchanged: `app.current_tenant = ''` in the settings.**
- **Unchanged in kind: the trust model.** The text is the app's own code. It is now also embedded in a wrapper. By
  reasoning, not by a case: a text that breaks the wrapper's parentheses still had to prepare alone, and it can mislead
  only its own result. Values never enter SQL text, as in the plain form.
- **Engine parity grows.** `pg` and pglite run `BEGIN READ ONLY`. They must refuse what the function refuses: a text
  with a semicolon, and a statement with no result columns. For the one case tested, a PREPARE's error is the
  statement's own (`column "nope" does not exist`).
- **New, from the review of the SQL**, each with a case in the test unless it says otherwise:
    - the wrapper's aliases are named from the call's random id, so a column named `o` or `q` cannot capture them;
    - the app's text is followed by a newline, so a trailing `--` comment cannot swallow the wrapper;
    - SQL NULL parameters, and a jsonb object, are refused; a NULL would skip the count check and bind every parameter as
      NULL;
    - every operator, function and cast type the body names is qualified with `pg_catalog` or its own schema. The
      function cannot pin `search_path`, because the app's text resolves its own names through it. No case tests this.
- **New: two limits to state.**
    - Row order depends on Postgres not reordering a subquery under a projection and a lateral. That holds in practice,
      and SQL does not promise it. The plain form's wrapper depends on the same.
    - A read with no rows returns no column names. Kysely needs none then.

## The two open questions

- **Is a client-side type cache still worth keeping for the read path?** No. The function describes on every call, and
  the call count is 1 cold or warm. A cache could only save the server's describe, at the cost of the stale-type window
  that `TYPE_CACHE_TTL_MS` bounds today. The read path then has no such window at all.
- **Does PREPARE's name collide under concurrency?** Not in what was tested:
    - each call names its statements from `gen_random_uuid()`;
    - a session runs one statement at a time;
    - a read cannot call the function again, since it runs as `app_user`, which holds no EXECUTE;
    - 32 calls at once over 4 connections each returned 21 rows of its own team. The four state reads taken after, one
      on each of the four connections, found no prepared statement.

    The review of the SQL suggested a further hardening, worth taking when #1233 is built: a fixed name, with any leftover
    deallocated on entry, so a leak heals on the next call.

## Why the describing form, and what it means for #1230

With #1230 alone, the plain function would make a cold read 2 calls and a warm one 1. The describing function makes
both 1, and it removes three things the plain form needs:

- a client-side rewrite of `$n` into `($1->>n)::type`, a tokenizer #1233's review flagged;
- a type cache on the read path, and its stale window;
- a separate describe of the result types, which decoding by type needs (S3 of #1233's review).

The describe moves into the database, where Postgres's own parser does it. The price is a longer function body to pin,
and about 0.13 ms more round-trip time per read on a loopback.

For #1230, the one-call describe, which is built next, this changes the scope and not the design:

- **#1230 is still needed.** Every statement that is not a read-only tenant read outside a transaction still describes
  on the client: writes, statements inside `withTenant` (the scope statement among them), the binding read, and the
  slug lookups, which read `tenants` and `organizations` as the login, not as `app_user`. Its one-call describe and the
  cast skip keep their value there.
- **Its in-flight sharing is worth less.** Concurrent cold reads no longer describe on the client, so sharing matters
  only for those other statements.
- **Share the SQL.** #1230's describe function and #1233's read function run the same PREPARE and the same walk of
  domains to their base type (`format_type(oid, -1)`). #1230 should write that walk once, in a form #1233 reuses, so
  both pins hold one shape.
- **No rewrite for the read path.** #1230 needs nothing that turns `$n` into a jsonb lookup.

## Follow-ups

None filed: each item above belongs to #1233 or #1230, whose comments carry it.
