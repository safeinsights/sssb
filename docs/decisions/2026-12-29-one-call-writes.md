# A write can be described, scoped and run in one Data API call

2026-12-29 · `spike/one-call-writes` · part of safeinsights/sssb#1369

**Recommendation: build it, once one read-only query on a live cluster has answered as expected (below).** This was a
spike. No function, migration or change to `withTenant` ships with it.

The prototype and its proofs are `packages/kit/src/adapters/real/one-call-writes.contract.test.ts`: the function, a small
driver over it, and each statement compared with the same one sent alone through the `pg` driver. Delete the file when a
building slice's function and proofs land. Counts and times are from embedded Postgres 18 and the Data API emulator.
**Nothing ran on AWS.** An independent review of the SQL and of its security argument (on Fable) could not get past the
guard and would build this, on the conditions listed at the end; what it found is in the prototype or below.

## What it saves

An adopter's change to one record, by the shape safeinsights/sssb#1369 gives (19 statements in six blocks, three of them
read-only), rebuilt over the fixture:

|                                              | New server | Warm |
| -------------------------------------------- | ---------: | ---: |
| Before safeinsights/sssb#1385, as reported   |         43 |   28 |
| Today                                        |         42 |   28 |
| Each statement described and run in one call |         29 |   28 |
| And its scope taken in the same call         |         26 |   25 |

- The first saving is all of a new server's questions about types but its opening call. They come back every five minutes
  for each statement, since what a server learned lasts that long, so a quiet app pays them again and again.
- The second is one call for each ordinary `withTenant`, on every server.
- What is left is begin, commit and the statements themselves.

## How it works

`sssb_run(tenant, parts, params)` is one function, called for every statement of a tenant's transaction:

1. it refuses a call that is not the driver's own (the guard, below);
2. it takes the role `app_user`, unless the transaction is under a role `app_user` may use, and the tenant,
   transaction-locally, as `withTenant`'s scope statement does;
3. it has Postgres infer the statement's types, with PREPARE, as `sssb_describe` does;
4. it runs the statement with `EXECUTE … USING`.

- **The driver sends the statement cut at its placeholders,** so the function writes it twice without reading SQL: with
  `$1` to be described, and with `(($1)[1]::uuid)` to be run. The second is the text the driver sends today,
  `(CAST(:kp1 AS uuid))`. Values stay parameters, and enter no SQL text.
- **Rows come back as Postgres's text for a whole row,** each value as its type writes it. No wrapper goes round the
  statement, so an `INSERT … RETURNING`, a `WITH` that writes and a `FOR UPDATE` run as they are.
- **No type is remembered,** so ADR-0002's five-minute window, in which a changed column's old type can convert a value,
  closes for every statement that goes this way.
- **What it cannot take goes as it does today**: a savepoint, an `EXPLAIN`, DDL, a `SELECT … INTO`, a text with a semicolon
  in it.

## What was compared, and is the same

`INSERT`, `UPDATE`, `DELETE` and `MERGE`, with and without `RETURNING`; upserts; a `WITH` that reads and one that writes;
row locks and `SKIP LOCKED`; an advisory lock. The rows, their order and the affected count are the same.

- **Fifteen kinds of failure** have the same message, SQLSTATE, constraint, column, table and detail: a duplicate, a
  CHECK, a NOT NULL, a foreign key, another tenant's row, a missing grant, a bad value, a domain's CHECK, bad syntax and
  others. A failed statement aborts the transaction, as now.
- **Twenty column types,** written and read, `bigint` past 2^53 and arrays with a quoted NULL among them.
- **A trigger, a `SECURITY DEFINER` function and a deferred trigger at commit** see the role, the login and the tenant they
  see today.
- **The row belongs to the transaction itself,** not to a subtransaction: the function catches nothing.
- **Nothing stays prepared** on the connection, after a success or a failure. A cancel that landed between the function's
  PREPARE and its DEALLOCATE, one catalog read apart, would leave one, until the Data API resets the connection.
- **SSSB's RLS coverage check** has nothing to say of the function, unchanged: it is an invoker function with no settings.

**What differs:**

- The affected count of a write that opens with `WITH` **and** returns rows. `pg` gives it, and the function cannot tell such
  a statement from a read. Kysely's own builders do not need it.
- A NUL in a value is refused either way, under another code (`22P05`, not `22021`), and an error's position in the text is
  not where the app's text has it. Nothing in the kit reads either.
- A placeholder the driver reads inside a literal, which its lexer's one known gap allows, is refused here, where the
  function first wrote into the literal. The review found that.

The review also ran, with the same result both ways: a blocked update that reads its row again, `lock_timeout` and
`NOWAIT`, sequence defaults stepping once, and the index a query uses.

## The guard: is it needed, and what if AWS breaks it?

**It is needed.** The function gives nobody a privilege, but it would give an _expression_ the power to run a statement.
Someone who can put SQL into a `WHERE` clause can already read every tenant's rows, as
`2026-12-27-one-call-tenant-read.md` says. They cannot run an `UPDATE` or a `DELETE` of their choosing: a `SELECT` does
not, the Data API refuses a second statement, and the built-in functions that run SQL refuse to write (the review tried
four). They can do no more than call functions they may execute, some of which write something of their own, such as a
large object. Without the guard, `WHERE x = (SELECT count(*) FROM sssb_run(…'delete from dockets'…))` deletes. A
function that does so unguarded is the test's control.

So the function runs only when both are true:

- **the call stack is one line deep** (`GET DIAGNOSTICS … PG_CONTEXT`): it was not called from a statement it is itself
  running;
- **the text the client sent starts with the driver's own call** (`current_query()`): it was not called from inside a
  statement sent alone.

Each half was taken out in turn, and a read then deleted. The review tried a nested query, a view and a function of the
app's, a trigger at commit and a parallel worker, and each was refused. A worker sees neither half, so the function must
stay `PARALLEL UNSAFE`. Marked safe, it got past the guard there, and Postgres refused to set the tenant in a worker.

**What if the Data API puts something else there, or nothing?** The function refuses, and the driver never relies on it.
Once a process, outside any transaction, the driver asks the function whether it answers. The question holds no value of
anyone's, so nobody's words can fake the answer. If it is refused, or the function is missing, every transaction makes
today's calls. Two tests hold that, one with a comment put before every text and one with no such function. That question
can take the place of the opening call a new server makes today, so it adds none.

One gap is left. Were AWS to answer as expected outside a transaction and otherwise inside one, the question would pass and
every transaction would then fail at its first call. That is safe, and it is an outage. So a building slice must also act
on a refusal of a transaction's first call: nothing has run, so it can roll back, begin again with today's calls, and stop
relying on the function. An error's words can hold a value, so the refusal is confirmed by asking again, never read
from the words.

**Could it be done without `current_query()`?**

- **By who may EXECUTE it: no.** After the first statement the transaction runs as `app_user`, so `app_user` needs it. If
  every call took the role for itself and gave it back, only the login would need it. But an injected expression can become
  the login (`set_config('role', 'none', true)`) and call it from a nested query.
- **By a value the driver passes, kept in the transaction: no.** A setting can be read and replaced by the same expression.
- **By the call stack alone: no.** A call in a statement sent plain, or in a view, is one line deep.
- **By a key: yes, at a cost.** A new server would make up a key and store its hash in a table only the owner writes; each
  call would pass the key as a parameter, which no expression can read, and a definer function would compare. It costs one
  more call for each new server, a table to clean, and a definer function to defend. The key must be registered by a plain
  `INSERT`, never through a function, which an expression could call. Hold it in reserve, for an answer from AWS that
  rules `current_query()` out.

**The question for a live cluster.** Read-only, touches no table, needs no migration:

```bash
aws rds-data execute-statement --resource-arn "$CLUSTER" --secret-arn "$SECRET" --database "$DB" \
  --sql "SELECT starts_with(current_query(), 'SELECT starts_with(current_query(), ') AS as_sent, current_query() AS text, CAST(:p AS text) AS p" \
  --parameters '[{"name":"p","value":{"stringValue":"x"}}]'
```

Expected: `as_sent` is `true`, and `text` is that statement from its first letter, with something like `$1` where `:p`
stood. Ask it once more with `--transaction-id`, since the calls that matter are made inside a transaction. If `as_sent` is
`false`, `text` says what AWS sends, and the choice is between matching that and the key.

## The scope: can a statement ever run without it?

**Every call names its tenant, not the first alone.** That costs nothing, and it is what makes the rest simple: whatever
became of the call before, the next one takes the role and the tenant for itself, also after a statement that made itself
the login, by name or with `none`. A call that names no tenant is refused.

What is left is a statement sent plain. So the driver sends one only once it knows the transaction has its scope, and
otherwise takes the scope first, alone, as it does today. Postgres takes a scope back when it was made inside a savepoint
that is rolled back. So a savepoint is made only under a scope, and after a rollback to one the scope counts as unknown.
Either rule is enough.

A test breaks each call of two transactions in turn, with an app that catches every error and goes on, and listens to what
Postgres ran, whether or not the driver was told:

| The call                     | What happens                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| was throttled, and never ran | The next call takes the scope. Nothing is committed, unless the app goes back to a savepoint before it |
| ran, and its answer was lost | The same                                                                                               |
| was sent twice               | Each time under its own scope. The driver sends none twice, as today                                   |
| found its transaction ended  | Refused by the Data API, and nothing runs                                                              |

In every case every statement that ran, ran as `app_user` for its tenant. Taking the rules out fails it. Were AWS ever to run a statement of an ended transaction outside it, which `docs/runbooks/data-api.md` tests for, a call of
this function would still be scoped, where today's statement would run as the login. The last row rests on that page: the
emulator's answer is not AWS's.

## What it costs

- **Postgres's own time.** Each statement is planned in full, as today, and described first:

    | Statement               | Alone  | In one call |
    | ----------------------- | ------ | ----------- |
    | An update by id         | 0.2 ms | 0.4 ms      |
    | A read of 200 rows      | 0.6 ms | 1.0 ms      |
    | An insert of 400 values | 0.6 ms | 2.3 ms      |
    | An insert of 1,600      | 1.7 ms | 11 ms       |
    | An insert of 8,000      | 7.3 ms | 151 ms      |

    A saved call is some 30 to 50 ms, by an adopter's measurements. The last rows grow with the square of the values, so a
    statement of more than about 2,000 should go as it does today.

- **What an operator sees.** `pg_stat_statements` counts only what a client sends unless told to track nested statements, so
  every such statement is one entry there, the function's. Performance Insights most likely shows the same. Neither was
  tried. A trigger that logs `current_query()` logs the function's call. The one-call read already does this to reads. Say so in the runbook, and have the request-timing line's counts say what they count.
- **The size of an answer.** Of the 1 MiB one may be, a page of plain rows takes 0.77 of what it takes today, JSON 1.23, and a
  text of nothing but quotes 2.0. A write that returns a great deal of JSON could pass today and fail so. A failed write
  cannot be made again another way, so a building slice has to decide what to do for one that returns `jsonb`.
- **A statement's text is no longer held to 65,536 characters** (a text of 70,000 ran), since it travels as a parameter. A gain, and one to use
  with care: a large insert is the slow kind above.

## What a building slice must hold

1. The live question above, answered, before anything is built.
2. A migration that adds the function, `PARALLEL UNSAFE`, granted to `app_user` and to a separate login where there is one,
   and pinned in every app's proofs as `sssb_tenant_read` is, that marking included. Its guard gets entries in
   `scripts/drills/list.mjs`.
3. The question asked once a process, in place of today's opening call; today's calls wherever it is refused; and a refused
   first call taken back and made again with them.
4. The scope named in every call, taken alone before anything sent plain, and the fault test over the real driver.
5. The limits, in the driver: about 2,000 values, the answer's size, and an app that switches to a role of its own inside a
   transaction, which then needs EXECUTE too.
6. No resending. A call that may have written is never sent again, as now.

**Upgrading a live deployment.** The migration adds a function and changes nothing else, so a server of the last release
does not notice it. A server of the new release in front of a database not yet migrated is refused once and makes
today's calls; it should ask again after five minutes, as the driver does for its other functions. If the migration is
rolled back under a running server, the next first call is refused and made again with today's calls (point 3).

## What becomes of the casts of safeinsights/sssb#1385

They save nothing more inside a transaction. **Leave them, and cast no more**: they are right, they are held by a test that
asks Postgres, and they still save a call wherever the function cannot be used. The list of uncast writes in
`2026-12-29-kit-writes-ask-no-types.md` is then settled as it stands. The casts of the tenant and team lookups and of the
auth port's binding read stay in use, since those run outside any tenant's transaction. Taking the others out could be a
tidying of its own later.

## Looked at, and left

- **A transaction of one statement as one call, with no begin and no commit.** It works: the function takes the scope and
  runs, and the Data API commits. That is 1 call where it is 4 warm today, for a notice, a preference or an audit row of its
  own. An answer over 1 MiB would be refused after the write was saved. The caller needs a way to say "this is all", so it
  is a feature of its own, and worth more to such a write than everything above.
- **Types from the schema, and a table of what servers learned.** Not tried: the first option works, keeps no types to go
  stale, and needs neither.
- **If nothing is done:** a new or quiet server goes on paying a call for each statement it has not seen in five minutes.
  Casting more of the kit's own writes would not change that for an app's statements, which are most of them.
