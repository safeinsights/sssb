---
'@sssb/kit': minor
---

### A new statement on the RDS Data API costs one extra call, not three to five

**Kind.** migration

**Action.** required

**What changed.** The Data API driver asks Postgres for a statement's parameter types the first time a server sends it.
Migration `0047_describe_statement` adds `public.sssb_describe(text)`, which answers in one call where the driver made
three inside a transaction and five outside. A statement that casts every parameter, each time it is used, to a common
built-in type written as one word (`$1::uuid`, `cast($1 as uuid)`; `text`, `int`, `bigint`, `bool`, `numeric`, `date`,
`timestamptz` and `jsonb` too) is not asked about, and SSSB's tenant scope and its team lookups now do that. On a server that
has just started, a create with its audit row makes 9 calls where 0.40.3 made 32, or 11 in a route that keeps the two
older team lookups (`sessionOrgOf` has its own entry). The same statement sent several times at once outside a transaction is asked about once,
and the answers are kept once per server process, however many copies of SSSB's modules the build holds. A transaction
that changes the schema, or its own `search_path`, no longer uses types remembered from before. The `pg` transport and
the simulated database behave as before.

**To adopt.** Run the migrations as usual. A server deployed before its migration keeps working, with about the old number
of calls. Required only of an app on the Data API that switches to a database role of its own with no `USAGE` on schema
`public` (`app_user` has it): the first such transaction on each new server can now fail with `permission denied for
schema public`, before the driver goes back to asking the old way. Grant it before you upgrade:

```sql
GRANT USAGE ON SCHEMA public TO your_role;
```

To save the last call on a raw statement your app sends often in an ordinary `withTenant`, cast its parameters:

```ts
sql`select name from items where id = ${id}::uuid`
```

**Now deletable.** A patch of your own to SSSB's Data API driver that keeps or shares parameter types, and requests sent
after a deploy only to have the types looked up before a person arrives.
