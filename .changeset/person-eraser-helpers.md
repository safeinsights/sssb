---
'@sssb/kit': patch
---

### Erasers for an app's own append-only tables

**Kind.** seam

**Action.** optional

**What changed.** Three new subpaths. `@sssb/kit/db/person-eraser` generates, from an app migration, a narrow
`SECURITY DEFINER` function that erases a person from one of the app's own tables, under the same rules as the
framework's eraser: tenant-confined, equality matches only, `app_user` alone may run it, and only for a running erase
request. `@sssb/kit/db/person-eraser-proofs`
proves it from the app's `rls-proofs.ts`. `@sssb/kit/db/personal-data` runs the erasers and keeps personal-data
requests.

**To adopt.** For a table that refuses `app_user` an UPDATE or a DELETE and names a person, describe it in the
migration that creates it, then generate and prove its eraser:

```ts
import { createPersonEraser, dropPersonEraser, type PersonEraserSpec } from '@sssb/kit/db/person-eraser'

export const ledgerEntriesEraser = {
    table: 'ledger_entries',
    match: { posted_by: 'id', posted_by_email: 'email' },
    erase: { posted_by: 'pseudonym', posted_by_email: 'unlinked', memo: 'blank' },
    rows: 'keep',
} as const satisfies PersonEraserSpec

export async function up(db: Kysely<any>) {
    // ...create the table, its grant and its policy...
    await createPersonEraser(db, ledgerEntriesEraser)
}
```

and in `src/app-config/db/rls-proofs.ts`,
`await provePersonEraser(context, ledgerEntriesEraser, { row: ({ orgId }) => ({ org_id: orgId, memo: 'a memo' }) })`
with `provePersonEraser` from `@sssb/kit/db/person-eraser-proofs`. The eraser runs only for a running erase request
that names the person and its replacements (the proof opens one for itself); nothing runs it until the request service
arrives in a later release. Give the table the tenant policy `FOR ALL` with no `TO`, as the generated app's first
table has: a policy the migrating role falls outside of leaves the eraser matching nothing, which
`provePersonEraser` reports in the contract tests' non-superuser owner pass.

**Now deletable.** A hand-written `SECURITY DEFINER` function that lets the application role rewrite or delete a
person's rows in an append-only table.
