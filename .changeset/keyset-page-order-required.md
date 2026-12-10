---
'@sssb/kit': patch
---

### `keysetPage` pages a table with no `created_at`, given its ordering column

**Kind.** seam

**Action.** optional

**What changed.** `keysetPage` (`@sssb/kit/db/keyset`) used to accept only tables with both an `id` and a
`created_at`, so a list over a table whose time column has another name (`audit_events`, ordered by `at`) needed a cast.
It now pages any table with an `id`. For a table without a `created_at`, the trailing `orderBy` is required, so leaving
it out is a compile error rather than a runtime SQL error. Every existing call compiles unchanged, `orderBy` stays
optional where the table has a `created_at`, and `KeysetTableName` keeps its meaning. The new
`KeysetPagedTableName` names every pageable table. A page's rows are now typed with the `keyset_at` they always
carried: the ordering key as Postgres renders it, in UTC with microseconds.

**To adopt.** Page such a table with its NOT NULL `timestamptz` column, and a `build` whose parameter is typed so
TypeScript reads the table before it checks the column:
`keysetPage(db, { tenantId, after, limit }, (trx: Transaction<DB>) => trx.selectFrom('audit_events').select(['id', 'action']).where('org_id', '=', orgId), 'at')`.

**Now deletable.** A cast of `keysetPage`'s `build` or table type, written to page a table whose time column is not
`created_at`.
