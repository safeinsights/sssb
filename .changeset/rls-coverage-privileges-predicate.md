---
'@sssb/kit': minor
---

### The RLS coverage check refuses TRUNCATE and its kin, judges a policy by its predicate, and checks partitions

**Kind.** seam

**Action.** required

**What changed.** The coverage half of the tenant-isolation proofs (the conformance suite's `rls-pglite` check and the
contract runner's `contract-rls`) is stricter. `app_user` may hold SELECT, INSERT, UPDATE and DELETE on a
table and nothing else: TRUNCATE (which ignores row-level security), TRIGGER, REFERENCES and MAINTAIN now fail it,
however granted, so `GRANT ALL ... TO app_user` does. Each permissive policy's expressions must be the tenant predicate,
`tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid`, alone or ANDed with more; a policy that
only mentions the setting no longer passes, nor one over a `tenant_id` that is not plain `uuid` (a domain may carry an
`=` of its own). A partition `app_user` is granted directly is held to everything a table is, since a query naming it
applies its own policies, not its parent's. And what the grants alone do not show now counts: a relation whose owner,
or whose schema's owner, `app_user` is a member of fails (the owner may disable row-level security, and drop and
replace the table), and a privilege held through a role `app_user` may only `SET ROLE` to counts as held.

**To adopt.** Run your unit and contract suites. Replace a `GRANT ALL` to `app_user` with the row privileges your
routes need. Write each policy as `src/app-config/db/migrations/1001_items.ts` does, the generated app's first
migration (once you have removed Items, read it in SSSB's repository at your release). A policy that isolates another way (through a
join, say) is named with its reason in a new optional export of `src/app-config/db/rls-proofs.ts`,
`export const rlsPolicyExceptions: RlsPolicyExceptions = { 'public.notes': { notes_by_org: '<why it isolates>' } }`
(`RlsPolicyExceptions` from `@sssb/kit/db/rls-proofs`), and proved in `appRlsProofs`. Revoke a direct grant on a
partition, and query its parent. Let a role `app_user` is not a member of own your tables and their schema, and keep
`tenant_id` a plain `uuid` column.
