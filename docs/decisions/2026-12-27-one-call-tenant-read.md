# Read-only tenant work: one Data API call a statement, and one meaning on every engine

2026-12-27 · `feat/one-call-tenant-read` · safeinsights/sssb#1233

On the RDS Data API every statement, begin and commit is an HTTPS call, so a `withTenant` around one read cost four
calls, and a fifth while the statement was new. `withTenant(tenantId, fn, { readOnly: true })` now costs one a statement.
Calls per request, from the budget test (`packages/kit/src/adapters/real/data-api-budget.contract.test.ts`):

| Request                | Cold before | Cold now | Warm before | Warm now |
| ---------------------- | ----------: | -------: | ----------: | -------: |
| A list                 |           7 |        3 |           5 |        2 |
| The bell's feed        |           9 |        4 |           6 |        3 |
| The list, four at once |          25 |        9 |          20 |        8 |

What a person waits for is the longest chain of calls: 3 cold and 2 warm for each of the three. A write is unchanged. On
the emulator, a call to the function takes about as long as the transaction it replaces (0.6 ms each, one parameter).
Nothing here has run against AWS: step 2 of `docs/runbooks/data-api.md` has the live check.

## The function

`public.sssb_tenant_read` (migration 0048) is the describing function the spike recommended
(`2026-12-27-describing-tenant-read-spike.md`): it takes the role and the tenant for its own run, prepares the text to
learn its types, and answers each value as its type's output text. The migration says what each line is for. What changed
from the spike and the reviews:

- **The tenant is put back by the body, not by the function's `SET` clause.** The reviews asked for
  `app.current_tenant = ''` in the settings. Postgres lets only a superuser, or a role granted SET on that
  parameter, put a setting it does not know in a function's `SET` clause, and Aurora's owner is neither: `permission denied to set parameter "app.current_tenant"`. The spike
  had created its function as a superuser. The body saves the tenant and puts it back, an error undoes it with the
  statement, and a drill takes the line out. `SET role = app_user` stays in the clause, where an ordinary owner may put it.
- **As shipped only its owner may execute it, and every app's proofs pin the function**
  (`packages/kit/src/db/tenant-read-proofs.ts`): its schema, signature, result, language, volatility, NULL handling,
  security, settings and body, that `app_user` neither owns it nor may execute it, through any role, and that there is no
  other of its name. The body is compared as text, not by a hash, so there is no second constant to keep. The
  RLS coverage check needed no exception. A role the app itself logs in as may be granted EXECUTE, and passes.
- **Its types come from `baseTypeNames`** (`packages/kit/src/db/describe-sql.ts`), for the parameters and the result alike.
  The driver decodes by those names in its own codec, not with node-postgres's parsers, so a Data API deployment still
  loads no `pg`, and both of the driver's paths decode with one set of rules.
- **The text is fenced with `OFFSET 0`.** Postgres would otherwise fold it into the query around it, which names each column
  more than once, and work out a computed column twice a row (measured in review: a 2 ms function over 200 rows took 910 ms,
  and 455 ms in a transaction).
- **EXECUTE is taken from everyone a deployment's default privileges gave it to**, not only from PUBLIC and `app_user`: a role
  `app_user` is a member of would have been enough.
- **It is created with `check_function_bodies` off.** Postgres checks a body with the function's settings in force, so as
  `app_user`, who may not execute it once PUBLIC's EXECUTE is gone. A deployment that withholds that by default could not
  have run the migration. A later migration that replaces the function needs the same.

## The API

- **An option on `withTenant`, never a fast path taken by itself.** A read can take a lock, or count on a setting or the
  `now()` of the read before it, and would lose either without a word. An option rather than a second method, because the port is an
  interface that apps' test doubles implement: one that ignores the option runs an ordinary transaction, which is right
  and only slower.
- **It hands over a `Transaction`**, so a query written for one runs on it. A narrower type would have caught a write as
  code is compiled, and would have refused every helper that takes a `trx`.
- **One meaning on every engine.** `pg` and pglite run the work in one read-only transaction, set by the scope's own
  statement (`transaction_read_only`), which saves the call a `BEGIN READ ONLY` would have cost the Data API's fallback.
  A statement that opens as something other than a read is refused before it is sent, with the same error everywhere
  (`NotAReadError`, whose code is Postgres's 25006), and the database refuses any other write or row lock. One that opens
  with a comment, or was compiled before it was handed over, is not looked at first. Without that check, a `SET LOCAL` would have passed under `pnpm dev` and failed when deployed. One
  contract test runs the same reads and the same refusals on pglite, `pg` and the Data API. A `select set_config(…)` is
  refused too: it is a `SET LOCAL` by another name, and a policy that reads the setting would find it on one engine only.
- **What still differs is what a transaction gives.** Statements on the Data API stand alone: each has its own
  `now()`, and a setting, an advisory lock or a `pg_notify` ends or goes out with its statement. The snapshot is no
  difference: `withTenant` runs at READ COMMITTED, where each statement takes its own. The port and the guide
  say to count on none of it.
- **`keysetPage` and the bell's feed read this way.** So a page's `build` may no longer lock its rows. That lock ended with
  the page's own transaction, before the caller had the rows, so it never held anything.

## What cannot be read in one call is read in a transaction

The driver falls back to a read-only transaction, with the same answer, for:

- a text with a semicolon, which the function refuses, since PL/pgSQL's `EXECUTE` runs every statement in its string. The
  driver does not refuse it, because `string_agg(name, '; ')` is an ordinary read;
- an `EXPLAIN` or a `SHOW`, which PREPARE does not take, and a select of no columns;
- parameters whose JSON's length times their number is over ten million. Each is read out of the whole of it, so that is
  what they cost: about 1 ms a million, against about 100 ms for the three calls saved. 500 ids are just within it;
- a database without the function, or a login not granted it. That is remembered for five minutes, so a server deployed
  before its migration works;
- **any call that failed in the database**, but one that was cancelled or timed out, which would only take as long again. A
  read is safe to make again. If it fails again, its error is the one an ordinary
  `withTenant` gives, which is what a caller acts on. If it does not, the call was at fault, and a warning says so. The known
  case is size: values travel as text in JSON, which writes some characters twice, and AWS's limits, on a result and on a row,
  come in words nobody has recorded. So the driver does not try to recognise them. The price of a read that
  fails is six calls on a warm server and seven on a new one, where ordinary work costs four and six, and one more if the
  error seems to say that the function is missing.

**That the function is missing is asked, never read from an error's words.** Postgres quotes a bad value in its error, so a
request could send `permission denied for function sssb_tenant_read` for an id, and turn the one call off for the whole
process, five minutes at a time. The security review did exactly that. Now such an error only makes the driver ask the
catalog.

**It refuses, and does not fall back, on a connection with a transaction open.** The call would be no part of the
transaction, so it would miss its writes. Sent into it, the function would leave the rest of it read-only.

**A throttled read is sent again**, as a describe is, since it can have written nothing.

## The trust model

- The SQL text is the app's own code, as trusted as a `withTenant` callback. No text is built from a request.
- Values reach it only as parameters, and enter no SQL text, the function's own included.
- **Nothing here withstands a hostile text.** In one statement, a nested query after `set_config('role', 'none', true)` reads
  every tenant's rows as the login, and one after a new `app.current_tenant` reads that tenant's. Ordinary work allows the
  same. A test records both on every engine, so nobody reads the function as a sandbox. The hardening, if the read path
  ever takes SQL the app did not write, is a second login that owns nothing (safeinsights/sssb#1233).

## Refused

- **A fixed name for the prepared statements, with a leftover removed on entry.** The spike's review suggested it, so that
  a leak heals. Every way out already removes both, a cancel and a timeout included, and the Data API resets a connection
  between calls. It would add a read of the catalog to every call.
- **`SET TRANSACTION READ ONLY` on `pg` alone.** Two mechanisms for one promise.
