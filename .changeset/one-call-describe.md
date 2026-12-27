---
'@sssb/kit': minor
---

### A new statement on the RDS Data API costs one extra call, not three to five

**Kind.** migration

**Action.** optional

**What changed.** The Data API driver asks Postgres for a statement's parameter types the first time a server sends it.
Migration `0047_describe_statement` adds `public.sssb_describe(text)`, which answers in one call where the driver made
three inside a transaction and five outside. A statement that casts every parameter to a built-in type (`$1::uuid`,
`cast($1 as uuid)`) is not asked about at all, and SSSB's tenant scope and its team lookups now do. On a server that has just
started, a create with its audit row makes 9 calls where it made 20. Statements sent at once outside a transaction share one lookup, and the
answers are kept once per server process, however many copies of SSSB's modules the build holds. A transaction that changes
the schema, or its own `search_path`, no longer uses types remembered from before. The `pg` transport and the
simulated database behave as before.

**To adopt.** Run the migrations as usual. A server deployed before its migration keeps working, with the old number of
calls. If a database role of your own runs statements through the driver without `USAGE` on schema `public`, grant it.
To save the last call on a raw statement your app sends often, cast its parameters:

```ts
sql`select name from items where id = ${id}::uuid`
```
