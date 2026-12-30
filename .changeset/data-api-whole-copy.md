---
'@sssb/kit': patch
---

### A person with a great deal of data gets their copy of it on the RDS Data API

**Kind.** none

**Action.** none

**What changed.** A person's copy of their data read each table whole, in one answer. The RDS Data API answers with at
most 1 MiB, so on that transport a person with enough rows got no copy: between 5,000 and 6,000 audit rows were enough, or
30 to 40 mails of about 30 KB each. The run failed five times and the export then ended as `export.timeout`, which did not
say why. `pg` and `pnpm dev` were not affected, and read as they did.

On the Data API a table that fits is still one statement. One that does not is now read in pages, and a row too large for
one answer, a mail with a very large body say, in pieces, so nothing is left out. SSSB's tests make a copy of 20,000 audit
rows, 200 mails and 5,000 rows of an app's table over an emulator of the Data API, and compare it with the same person's
rows read over `pg`.

- **Your own tables** are read so where their primary key is `id` alone, of a type such as `uuid`, `bigint` or `text`, as
  the generated app's is, where `app_user` may read the whole table, and where the entry exports at most 150 columns. Any
  other is still read in one statement: past 1 MiB on the Data API no copy is made. What your `export` hook reads is yours
  to page.
- **A Data API port of your own** (few apps have one) says how much one answer may hold in the new optional
  `DbPort.maxAnswerBytes`; without it a copy is read as before.
- **The server's log** says which table a failed run was reading, or before which it ran out of time, and what the last
  failure was when an export is given up on.
- **A single value** over about 900 KB that is not text, JSON or bytes, an array say, is in the copy as the text Postgres
  writes it as, on the Data API.

**On a running deployment** there is nothing to do and no migration. A person whose copy could not be made gets it by
asking again from their profile, which SSSB's tests show. One that has failed fewer than five times is made by its next run.

A copy that takes more than the 10 seconds a run has to read and build is still not made, and no setting changes that yet
(safeinsights/sssb#1387).
