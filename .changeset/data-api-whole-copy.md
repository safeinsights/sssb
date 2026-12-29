---
'@sssb/kit': patch
---

### A person with a great deal of data gets the copy of it they ask for on the RDS Data API

**Kind.** none

**Action.** none

**What changed.** A person's copy of their data read each table whole, in one answer. The RDS Data API answers with at
most 1 MiB, so on that transport a person with enough rows got no copy: between 5,000 and 6,000 audit rows were enough, or
30 to 40 mails of about 30 KB each. The run failed five times and the export then ended as `export.timeout`, which did not
say why. `pg` and `pnpm dev` were not affected.

Each table is now read in pages, on every transport. A row too large for one answer, a mail with a very large body say, is
read in pieces, so nothing is left out. SSSB's tests make a copy of 20,000 audit rows, 200 mails and 5,000 rows of an
app's table over an emulator of the Data API, and compare it with what `pg` gives, row for row. It took about 70 calls.

- **Your own tables** are read so where their primary key is `id` alone, as in the generated app's. Any other table is
  still read in one statement: past 1 MiB on the Data API no copy is made. What your `export` hook reads is yours to page.
- **The order** of an app table's rows in the copy is now by `id`; it was whatever the database gave. A person's
  notification preferences and the rest are in the order they were.
- **The server's log** says which table a failed run was reading, or that it ran out of time there, and what the last
  failure was when an export is given up on.
- **Erasures in a tenant with many teams** on the Data API: somewhere between 4,000 and 12,000 teams, SSSB could no longer
  list them, and an erasure could not finish. It can now.

**On a running deployment** there is nothing to do and no migration. A person whose copy could not be made gets it by
asking again from their profile, which SSSB's tests show. One that has failed fewer than five times is made by its next run.

A copy that takes more than the 10 seconds a run has to read and build is still not made, and no setting changes that yet
(safeinsights/sssb#1387).
