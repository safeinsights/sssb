# A person's copy of their data is cut to what the RDS Data API can answer, and only there

2026-12-29, branch `fix/data-api-whole-copy`, safeinsights/sssb#1378.

The copy read each table whole. The RDS Data API answers with at most 1 MiB, so a person with enough rows got no copy
there, and the log did not say why. `packages/kit/src/db/rows-in-pages.ts` now reads every row of a query, however
many and however large.

## Only the transport with the limit pays for it

`DbPort.maxAnswerBytes` says how much one statement may answer with. The Data API's port sets it; `pg` and the
simulated database leave it out, and there each table is the one query it always was.

The first version read in pages on every transport, so that none behaved in a way the others did not. Its reviews
measured what that cost on `pg`: a mail of 26 MB that was copied in 0.8 seconds ran out of time, and for a person with
three mails among three million Postgres could choose to walk the whole primary key. A limit one transport has is no
reason to slow the others.

## On the Data API: one statement where it fits, else one listing and pages by key

- The query is first sent in a form that answers with the rows only if they fit. So a copy of the usual size costs a
  statement a table, as before.
- If they do not fit, one scan lists their keys, their place in the order and their sizes. Postgres measures each
  value as JSON, escaping included, which is what an answer holds. Naming the rows is bounded too: a listing names
  about 15,000 small rows, or 2,500 of 60 KB, and then goes on from the last. It always names at least one, so a
  listing that names none means that there are none.
- The rows are then read by their keys, in pages of at most seven eighths of a mebibyte, filled to within a sixteenth
  of that where the rows are small.

The order is the query's own, worked out in the database, so its collation and microseconds hold.

## What is read when a table takes several statements

The modules said that every table was read "at one moment". That was never so: at READ COMMITTED each statement sees
what has been committed by then. Now two pages of one table do too. What holds, each with a test:

- No row is in the copy twice, and every row that was there throughout is in it.
- Each row is one version of itself. Every statement that reads part of a large row asks for the version the first one
  saw (`xmin`, which each change makes a new one), and the row is read again from the start if it has another. After
  the fifth reading the run fails.
- An erasure of the person still wins. Pages after it find nothing, and the run checks for one that is running or
  settling before it reads, after it stores the copy and after it is done, as it did.

Rejected: one snapshot for the whole copy (REPEATABLE READ). The level has to be set by a statement before any other
in a transaction the Data API opens, which nothing here has tried on AWS, and a failure would cost every copy.

## A row larger than one answer is read in pieces

Its small columns come together in one statement, a larger one in a statement of its own, and one larger than an
answer in pieces of about 660,000 bytes, as base64. Pieces are bytes and not characters, so their size is known and
none is cut through a character that must then be read. Text, JSON and bytes come back as they do otherwise. A single
value of any other type over about 900 KB, an array say, is in the copy as the text Postgres writes it as. A large
array of arrays is not measured exactly, and may fail the copy, which the log then says.

Rejected: leaving the column out with a line in the copy. A complete copy cost little more than an honest gap.

## A table whose primary key is not `id` alone is read whole, as before

So is one whose `id` is of a type that JavaScript does not hold exactly (a `timestamptz` loses its microseconds), one
the app's role may read by some columns alone, and an entry that exports more than 150 columns, whose statements could
pass 65,536 characters. Past 1 MiB on the Data API the copy then fails, and the log names the table. Paging by `ctid`,
the row's place, is not safe at READ COMMITTED: an update moves a row, so it could be read twice or missed.

## Time

Over the emulator, a copy of 20,000 audit rows, 200 mails of 30 KB and 5,000 rows of an app's table takes about 72
statements and two transactions on a server that has just started, 76 calls: 3.8 seconds at an assumed 50 ms, of the
10 a run may take. 22 of them ask for the statements' types, which a warm server does not. A row of a megabyte takes
three or four statements. 100,000 audit rows among a million took about 60 statements and 4.3 seconds of the
emulator's own time.

The time is now checked before each statement that reads rows, so a run stops between two and not past them all. A
copy that needs more is not made: each run starts again, five in all, and the export then ends `blocked`. The person's
profile says their copy could not be made, and they can ask again. No setting gives a run more time
(safeinsights/sssb#1387), and nothing keeps a half-made copy between runs.

## Left as it was

`tenantOrgs`, which an erasure lists a tenant's teams with, still reads them whole (safeinsights/sssb#1380). It was
changed here at first and put back: a test the generator writes into every app stubs that query by its shape, so
another shape would fail adopters' tests on upgrade.
