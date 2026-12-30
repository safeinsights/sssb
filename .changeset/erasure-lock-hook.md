---
'@sssb/kit': minor
---

### An app can take its row locks before an erasure changes its tables

**Kind.** seam

**Action.** optional

**What changed.** The personal-data inventory takes an optional `lock` hook, called first in the transaction that erases
its tables (all but those with `eraser: 'generated'`). It is for an app whose own change locks two or more rows a person
can be named in: without it, that change and an erasure can wait on each other, and Postgres aborts one, sometimes the
person's request. Any other app can skip it. An app without the hook erases exactly as before, and the upgrade does nothing to a
running deployment.

**To adopt.** In `src/app-config/personal-data.ts`, add `lock` beside `policy`, and take the locks your change takes, in
its order:

```ts
lock: ({ subject, trx }) =>
    trx
        .selectFrom('items')
        .select('id')
        .where('created_by_user_id', '=', subject.userId)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .forNoKeyUpdate()
        .execute(),
```

Lock every row the erasure writes, as strongly as it does: `forNoKeyUpdate()` for an entry with `rows: 'keep'`, `forUpdate()`
for `rows: 'delete'`. No gate sees one that is missing or too weak. The hook may only read and lock, and lets its errors out: the erasure's step then fails as `step-4.lock` and is tried again. The
guide's `personal-data` topic has the rest.

**Now deletable.** A table listed under `covers`, and erased by hand in the `erase` hook, only so that its rows were
locked in the app's order: list the table under `tables` instead, since every table must be in one of the lists.
