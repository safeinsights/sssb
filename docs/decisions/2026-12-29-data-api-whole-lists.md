# Long lists on the RDS Data API: pages bounded by size, and ids in one array parameter

2026-12-29, branch `fix/data-api-whole-lists`, safeinsights/sssb#1355.

Several of the kit's reads and writes took a whole list at once. The RDS Data API refuses a statement of more than
65,536 characters and an answer over 1 MiB, so they failed past a size. The one that mattered is the erasure replay
after a database restore: past it, the people the restore brought back stayed.

## What AWS documents, read 2026-12-29

- **A statement's text:** at most 65,536 (`ExecuteStatement`, field `sql`).
- **An answer:** "The response size limit is 1 MiB" (Aurora User Guide, Data API limitations and troubleshooting).
- **A request:** "The maximum size of the HTTP request submitted through the Data API is 4 MiB", headers and JSON
  notation included. Only the `BatchExecuteStatement` reference says so. The `ExecuteStatement` reference gives no
  size, and no page gives one for a parameter. The kit takes 4 MiB to hold for both, and the emulator now refuses
  more.
- **Arrays:** array parameters are not supported, and "Data API doesn't support arrays of universally unique
  identifiers (UUIDs)", with no word on whether that means what is sent, what is answered, or both.
- **One row:** no size is given. `docs/runbooks/data-api.md` tests for 64 KB a row, which the troubleshooting page
  listed when that was written and does not now. If it still holds, a target of more than about 900 addresses cannot
  be read.

## Ids travel as one array parameter

`family.idAmong` sends a list of ids as the text of one Postgres array, so the statement is as long for one id as for
ten thousand. The kit already sends arrays so. Measured, 10,000 ids make a request of 411 KB, and the answer of a page
at its bound, 400 targets all quotes, is 832 KB. A write of 1,000 matches is about 250 KB for people of two addresses
(an estimate). The writes are bounded by bytes too.

- It is an array of text, cast to uuid inside the statement, so the Data API is handed no array of UUIDs.
- The cast stands in `ARRAY(SELECT …)`, which Postgres runs once a statement. Written as `$1::text[]::uuid[]`, or as
  `IN (SELECT … FROM unnest(…))` under a nested loop, it ran again for every row looked at: 41 seconds for 12,000 ids
  of 11,000 rows on real Postgres, against 0.1.

Rejected: splitting each `in` list into lots. It costs a call for every 500 to 2,500 ids. The replay's question which
logged erasures are current runs on every tick over every erasure ever logged: 100,000 now take 20 statements, not
200, and a third of the time.

## The replay's targets are paged by size as well as by count

A target holds a hash for each address of its person, and nothing caps a person's addresses. So a page is at most
1,000 targets and 400 KiB as the database counts them, whichever comes first, and always at least one. The answer
carries an entry as JSON inside JSON, where every quote and backslash is escaped: 400 KiB stays under 1 MiB even if
every byte is. The pages are read under the lock on the scan's row, which everything that changes a target takes
first, so they agree with each other and with the scan.

What the scan matched is written 1,000 targets a statement. Before, it was a call a person once the scan's slice had
ended: 1,200 people took 1,200 calls, 64 seconds at an assumed 50 ms each, where a server has 30 in all. Cut off
there, the transaction is rolled back and the next tick does the same. That was not run on AWS, whose latency here is
assumed.

**What a tick does with 5,000 targets**, over the emulator with 50 ms added to each call and none to the store's:

| The replay's window      | What it did                              |
| ------------------------ | ---------------------------------------- |
| 19 s, a calm tick        | 650 to 900 a tick, all in six ticks      |
| 4 s, deliveries ran long | 125 to 175 a tick once the scan was done |
| 2 s                      | about 50 a tick once the scan was done   |
| 1 s                      | none in 14 ticks                         |

These were taken on a prototype of this change. The shortest window needs due erasures that fill the tick, and with
none reopened they run out. What a tick did is kept. A tick still reads every target, not only those it will run.

## Every live token is revoked in batches, in one transaction

After a restore the guard revokes 2,000 tokens at a time, each batch with its audit rows, and counts the restore as
handled in the same transaction. It ends when a batch finds none. So a token whose mint commits meanwhile is revoked
too, where one statement did not see it: that is the safe side. 20,000 tokens are about 120 statements, some six
seconds at 50 ms.

All of them in one transaction has a ceiling of its own: a tenant with several tens of thousands of live tokens (an
estimate) could outlast the server's time limit, and then nothing is revoked or counted, on every tick. A commit a
batch, with the counter moved in the last, would lift it. It was not done because a restore must never leave some
tokens live with the revocation counted as done, and one transaction says so by itself.

## A mark-read request names at most 10,000 ids

The handler answers 400 past that, on every transport. The limit is far above the bell's 20 because on `pg` a longer
list works today, and a low one would break an app's own client there for nothing. A review measured the worst case on
real Postgres: 10,000 ids, a person with 50,000 unread notices and a table never analyzed take 0.85 seconds, where the
parameters one by one took 0.05. With statistics the new form is the faster.

## A delivery drain with no bound

It lists 4,000 at a time by id and sorts them. Paged by when each is due, it would skip rows: a JavaScript date drops
the microseconds.

## Left for later

A person's copy of their data (safeinsights/sssb#1378), the job sweeps (safeinsights/sssb#1379), three reads of the
personal-data service (safeinsights/sssb#1380) and webhook endpoints (safeinsights/sssb#1381) still read whole lists.
The two ceilings named above, the tokens' one transaction and the targets a tick does not need, are safeinsights/sssb#1383.

**Later the same day:** a person's copy is read in pages (`docs/decisions/2026-12-29-a-copy-read-in-pages.md`).
