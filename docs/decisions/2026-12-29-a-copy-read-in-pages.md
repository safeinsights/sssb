# A person's copy of their data is read in pages, and a very large row in pieces

2026-12-29, branch `fix/data-api-whole-copy`, safeinsights/sssb#1378.

The copy read each table whole. The RDS Data API answers with at most 1 MiB, so a person with enough rows got no copy
there, and the log did not say why. `packages/kit/src/db/rows-in-pages.ts` now reads every row of a query, however
many and however large.

## Pages follow the primary key, bounded by the exact size of the answer

A page is at most 2,000 rows and 800 KiB. Postgres measures each value as JSON, escaping included, which is what the
answer holds, so the bound is close to the limit and still under it. It is stricter than the erasure replay's page
(`docs/decisions/2026-12-29-data-api-whole-lists.md`), which doubles the raw size because it knows its values are
hashes. The two were not made one: that one reads one fixed table under a lock, and this one any query by columns
named at run time.

Rows come back in the key's order and are sorted into the copy's order afterwards, by an instant kept to the
microsecond. Paging by the instant itself would have to break ties, and by a value that may change.

## What the pages guarantee

The modules said every table was read "at one moment". That was never so: at READ COMMITTED each statement sees what
has been committed by then, so two tables' reads saw two moments. Now two pages of one table do too. What holds, each
with a test:

- No row is in the copy twice, and every row that was there throughout is in it. The key does not change.
- Each row is one version of itself, a row read in pieces too: each piece is asked for only while a digest of the
  row's columns is what it was at the first. If it changed, the row is read again from the start, up to five times,
  and then the run fails.
- A row written after its page was read is not in the copy, as one written after the statement was not before.
- An erasure of the person still wins. Pages after it find nothing, and the run checks for one that is running or
  settling before it reads, after it stores the copy and after it is done, as it did.

Rejected: one snapshot for the whole copy (REPEATABLE READ). It would make all of it one moment, but the isolation
level has to be set by a statement before any other in a transaction the Data API opens, which nothing here has tried
on AWS, and a failure would cost every copy.

## A row larger than one answer is read in pieces

Its columns are read one at a time, and one over the bound in pieces of 600,000 bytes, as base64. Pieces are bytes and
not characters, so their size is known and no character is cut. Text, JSON and bytes come back as the transports give
them. A value of any other type that large, an array say, is put in the copy as the text Postgres writes it as.

Rejected: leaving the column out with a line in the copy. A complete copy cost no more code than an honest gap.

## A table whose primary key is not `id` alone is read whole, as before

Paging by `ctid`, the row's place, is not safe at READ COMMITTED: an update moves a row, so it could be read twice or
missed. Paging by a composite key would need its values carried exactly, whatever their types. The guide already asks
for an `id` key for the erasure's replay, and now says what its absence costs here. Past 1 MiB the copy fails, and the
log names the table.

## Time

The copy of 20,000 audit rows, 200 mails of 30 KB and 5,000 app rows takes 63 statements and two transactions, 67
calls: 3.4 seconds at an assumed 50 ms, of the 10 a run may take (6 at the least the tick gives it). The time is now
checked before each statement, so a run stops between two and not past them all.

A copy that needs more than that is not made. Ten seconds are about 200 calls of up to 800 KB, so few people should.
Each run starts again, five in all, and the export then ends `blocked`: the person's profile says their copy could not
be made, and they can ask again. No setting gives a run more time (safeinsights/sssb#1387), and nothing keeps a
half-made copy between runs.
