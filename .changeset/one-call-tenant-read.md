---
'@sssb/kit': minor
---

### A read-only `withTenant`, which costs one RDS Data API call a statement

**Kind.** migration

**Action.** required

**What changed.** `db.withTenant(tenantId, fn, { readOnly: true })` runs work that only reads. On the RDS Data API each of its
statements is one call to `public.sssb_tenant_read` (migration `0048_tenant_read`), where a transaction adds three (a few
kinds are read in a transaction all the same). On `pg` and the simulated database it is a read-only transaction. On every
engine a statement that opens as something other than a read is refused before it is sent (an error with code `25006`),
and the database refuses any other write or row lock. `keysetPage` and the bell's feed read this way now. With this
release's other Data API entries, a list whose route takes its team from `sessionOrgOf` makes 2 calls on a warm server
where 0.40.3 made 7, and 3 on one that has just started where it made 28, the read of the session's team included. A
route that keeps the two older lookups makes 4 and 5.

The proof suite your app runs now also holds `public.sssb_tenant_read` to what SSSB shipped. A migration of yours that
changes what it does or whose rights it runs with, or that grants it to PUBLIC, to `app_user` or to a role `app_user` is
a member of, fails there.

**To adopt.** Run the migrations as usual. A server deployed before its migration keeps working, with the old number of
calls. Required only of an app that passes `keysetPage` a `build` that locks its rows (`forUpdate`) or calls a function
that writes: the page is read-only now, so the database refuses it. Drop the lock, which never outlived the page, and
move the write to a `withTenant` of its own. If your app logs in as another role than the one that runs its migrations
(`SssbApp`'s does not), grant that role the function, or its reads stay in transactions:

```sql
GRANT EXECUTE ON FUNCTION public.sssb_tenant_read(text, text, jsonb) TO your_login;
```

To save calls in a read of your own, pass the option. Its statements stand alone, so start independent ones together, and
keep a read that must see your own write, hold a lock or be audited in an ordinary `withTenant`:

```ts
const [items, total] = await db.withTenant(tenantId, (trx) => Promise.all([newest(trx), count(trx)]), {
    readOnly: true,
})
```

**Now deletable.** Reads of your own joined into one statement, or put in one transaction, only to save the begin, scope
and commit calls: send each by itself, read-only. Keep one that is audited, holds a lock or must see your own write.
