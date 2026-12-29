# Recipe: fewer calls on the RDS Data API

On the Data API (`params.database.transport` `'data-api'`) every statement, every begin and every commit is an HTTPS call
of its own. A request waits for each one that follows another, so what a route costs there is mostly how many calls it
makes one after the other. An adopter's sandbox measured about 32 ms a call on a warm server
(safeinsights/sssb#1230). The `pg` transport sends the same statements over one connection, where each round trip is far cheaper.

The counts here are from the contract suite's Data API emulator, on 2026-12-27, with safeinsights/sssb#1230,
safeinsights/sssb#1232 and safeinsights/sssb#1233 in, and the audited read's again on 2026-12-29. Nothing was timed on AWS. **Warm** is a server that has run the statements before. A **new
server** also asks Postgres once for the parameter types of each statement with a parameter it does not cast, and once whether SSSB's
function for that is there. It asks a statement's types again when what it learned is five minutes old. A read-only read
asks nothing on either.

One limit holds for every saving here: none may let a removed person act longer, or skip or delay an audit row. So no
role or standing is cached between requests.

## Measure your own routes

- In a test: `emulatedDataApi` (`@sssb/kit/testing/contract`) counts a route handler's calls, its describes and its
  longest chain of calls made one after the other. SSSB's showcase has the worked example,
  `apps/showcase/tests/contract/data-api-cost.test.ts`. `pnpm test:contract` runs such a file with your other contract
  tests.
- In a deployment: turn on the request-timing line (SSSB's guide, topic `vendors-and-environment`). A request's Data
  API calls are its `dbCalls` plus its `dbDescribeCalls`, and `dbWallMs` is the time any of them was in flight, or the
  request waited for a describe another request was making.

## What a tenant read costs

An ordinary `withTenant` that reads once is four calls: begin, the scope statement, the read, commit. Each further
statement in it adds one. A read-only one is one call a statement and nothing else. The first row below is a whole
request's database work, the auth port's read of the session's team included, with `keysetPage` for the list. The others
are the `withTenant` work alone, ordinary where they do not say read-only.

| Choice                                                               | Warm      | New server | Calls saved, warm |
| -------------------------------------------------------------------- | --------- | ---------- | ----------------- |
| A list: `sessionOrgOf`, not `tenantIdForSlug` and `orgIdForSlug`     | 2, not 4  | 3, not 5   | 2                 |
| One read, read-only, not ordinary                                    | 1, not 4  | 1, not 6   | 3                 |
| Two reads, read-only and together, not in one ordinary `withTenant`  | 2, not 5  | 2, not 8   | 3                 |
| Two reads in one `withTenant`, not in two, one after the other       | 5, not 8  | 8, not 11  | 3                 |
| A page's total in the page's statement, not a second, read-only one  | 1, not 2  | 1, not 2   | 1                 |
| Five rows in one `insert`, not five inserts                          | 4, not 8  | 6, not 10  | 4                 |
| Four things a screen shows in one statement, not four                | 4, not 7  | 6, not 12  | 3                 |
| An audited read's three statements in one `withTenant`, not in three | 6, not 12 | 9, not 15  | 6                 |
| Every parameter of a raw statement cast                              | the same  | one fewer¹ | 0                 |

¹ Two fewer where that statement would have been the first the server asks about.

## Work that only reads

`{ readOnly: true }` makes each statement one call, to a function of SSSB's that takes the tenant's scope for its own run:

```ts
const [newest, [count]] = await db.withTenant(
    org.tenantId,
    (trx) =>
        Promise.all([
            trx.selectFrom('items').select(['id', 'title']).where('org_id', '=', org.id).limit(5).execute(),
            trx
                .selectFrom('items')
                .select((eb) => eb.fn.countAll<string>().as('n'))
                .where('org_id', '=', org.id)
                .execute(),
        ]),
    { readOnly: true },
)
```

Those two are two calls, sent together, so the request waits for one. `keysetPage`, the bell's feed and SSSB's reads
of agreements, notification preferences, a team's time zone, the people directory and the activity list's actors, and its
lists of webhook endpoints, personal tokens, personal-data requests and jobs, already read this way. Use it for a
read a person waits for, in an app that may run on the Data API. On `pg` and in `pnpm dev` it is a read-only transaction,
and saves nothing there.

- **Its statements stand alone.** Nothing one sets, locks or writes is there for the next. A read that must see your own
  write, or hold a lock while something else is done, stays in an ordinary `withTenant`.
- **An audited read stays in an ordinary `withTenant` too**, with its count and its audit row (below). Read-only work
  cannot write the row, and a read answered without it is what the trail exists to prevent.
- **Merging blocks saves nothing here**, since there is no begin or commit to share.
- **Some reads are still made in a transaction**, with the same answer and the old number of calls: a text with a `;` in it,
  even in a literal (`string_agg(name, '; ')`: pass the separator as a parameter), an `EXPLAIN`, a great many parameters
  (more than about 500 ids, fewer if they are long), and all of them on a database whose migrations have not run, or for
  a login that may not execute the function. So keep to what a transaction takes: a `char(n)` column, which the Data API
  is taken to refuse there (SSSB's emulator does), passes in one call and then fails in these cases. Cast it to `text`.
- **A read that fails in the database costs both**, unless it was cancelled or timed out: the call, then a transaction,
  whose answer or error you get.

## The session's team

Under the identity provider's organizations, the auth port reads the session's team on every request.
`sessionOrgOf(db, user)` from `@sssb/kit/db/session-scope` answers from that row, and `sessionTenantOf` for the tenant
alone; hand them the `user` the auth port returned, itself and not a copy. The generated app's
`apps/starter/src/app/api/items/route.ts` does. Under a fixed org source the port reads no row, so each makes one read,
`sessionOrgOf` of the tenant and the team together (safeinsights/sssb#1313). A list there is 2 calls on a warm server and
3 on a new one, as under the provider's organizations, where the two lookups one after the other make it 3 and 4.

## One transaction, not one after another

Each ordinary `withTenant` costs a begin, a scope and a commit of its own, so put what runs one after the other in one.

Blocks that already run side by side are another matter. Two reads in two `withTenant` blocks started together are 8
calls, but the request waits for only 4 of them, where one block with both reads is 5 calls and waits for all 5. On a
new server it is 12 calls and a wait of 6, against 8 and 8. Merge them to make fewer calls, not to answer sooner.

`keysetPage` opens its own `withTenant`, as some other functions of SSSB's that take `db` do. Keep two blocks, too,
where something else comes between them, such as a provider, a model or storage (the Data API ends a transaction left
idle for three minutes), where `authorize` needs the row before the change, where one must commit whether or not the
other does, where a failed statement is tried again, or where a job commits in batches.

## A list and its total

Give the page's query the total as a column, as SSSB's bell does its unread count. A second statement for the count
would be one call more in read-only work, and four in an ordinary `withTenant`.

```ts
const page = await keysetPage(db, { tenantId: org.tenantId, after, limit }, (trx) =>
    trx
        .selectFrom('items')
        .select(['id', 'title', 'created_at'])
        .select((eb) =>
            eb.selectFrom('items').select(eb.fn.countAll<string>().as('n')).where('org_id', '=', org.id).as('total'),
        )
        .where('org_id', '=', org.id),
)
const total = page.rows[0] ? Number(page.rows[0].total) : after ? null : 0
```

Not `count(*) over ()`: `keysetPage` adds the cursor to your query, so from the second page on a window counts only the
rows from the cursor on. An empty page carries no total, so the snippet says it is unknown (`null`) after a cursor.

## Writes

- A multi-row insert, `.values(rows)`, is one call. A statement's text holds at most 65,536 characters, so split a very
  large one, into inserts in the same `withTenant`.
- Each number of rows is a statement of its own, so each is described on its own.
- A list of ids, `.where('id', 'in', ids)`, writes a parameter for each, and fails past about 2,500 of them. Take them
  a few hundred at a time in the same `withTenant`, or refuse a request that names more.
- Many audit rows are one call too, one for each 200: `recordAuditEventsIn` (`@sssb/kit/db/audit`). Each event still
  gets its row.
- SSSB's own audit rows (up to 140 in one list), webhook events (up to 200 deliveries), notices and job submissions cast their values, so a new
  server asks nothing about them: a change of yours pays for the types of its own statements alone.
- Many webhook events are three, as one event is: `enqueueWebhookEventsIn` (`@sssb/kit/db/webhooks`), with one more for
  each further 250 deliveries, 3 MiB of payloads or 1,000 teams.
- SSSB's driver sends no `BatchExecuteStatement`. A multi-row insert already does that job in one call.

## Raw SQL: cast every parameter

A statement whose parameters are all cast to built-in types is never described:

```ts
await sql`select id from items where org_id = ${org.id}::uuid and title = ${title}::text`.execute(trx)
```

- Every parameter, each time it is used. A statement with one uncast parameter is described whole.
- A one-word built-in name (`uuid`, `text`, `int`, `bigint`, `bool`, `numeric`, `date`, `timestamptz`, `jsonb`; an array
  `[]` is fine). Not `timestamp with time zone` or `double precision`, not a domain or an enum of yours, not a quoted or
  schema-qualified name.
- Cast to the column's own type, since a cast to another can change what matches, or keep an index from being used. Where
  the column's type is not one of these, leave the statement uncast: it costs one describe.
- Not in read-only work, where nothing is described, cast or not.
- Never a length: `::varchar(3)` cuts a long value off, where the same value stored uncast is refused.

A statement Kysely builds with a parameter it does not cast is described once per server, and again when that is five minutes old. Leave
it as it is.

## A screen in one statement

What a screen shows around its rows, in bounded numbers, can be one statement with Kysely's `jsonArrayFrom` and
`jsonObjectFrom`:

```ts
import { jsonArrayFrom } from 'kysely/helpers/postgres'

const summary = await db.withTenant(
    org.tenantId,
    (trx) =>
        trx
            .selectNoFrom((eb) => [
                jsonArrayFrom(
                    eb
                        .selectFrom('items')
                        .select(['id', 'title', 'created_at'])
                        .where('org_id', '=', org.id)
                        .orderBy('created_at', 'desc')
                        .limit(5),
                ).as('newest'),
                eb
                    .selectFrom('items')
                    .select(eb.fn.countAll<string>().as('n'))
                    .where('org_id', '=', org.id)
                    .as('total'),
            ])
            .executeTakeFirstOrThrow(),
    { readOnly: true },
)
```

Row-level security applies to each sub-select. A list that can grow still pages through `keysetPage`: this is for what
stands beside it. What it changes:

- **A value inside the JSON comes back as JSON**, whatever its Kysely type says. An instant is a string with an offset
  (`2026-12-27T10:11:12.123456+00:00`), not a `Date`, and its offset follows the database session's time zone. A
  `bigint`, a `count(*)` and a `numeric` are numbers, not strings: `9007199254740993` comes back as `9007199254740992`,
  and `1.10` as `1.1`. Cast such a column to text in the sub-select. `bytea` is hex text (`\x00ff`). A scalar sub-select
  beside the arrays, as `total` above, is not JSON and reads as any column does.
- **The 1 MiB response limit is the whole statement's.** Two reads of 600 kB each pass; one statement holding both is
  refused.
- **It fails or succeeds whole.**

## Audited reads

A read that must be on the trail does its count and `recordAuditEventIn` beside the read in one `withTenant`, after
`authorize`, and returns the secret only after that commits. SSSB's guide, topic `data`, has the whole rule, the refusal
that has to be counted and the lock a limit needs included. One block is also the cheapest way to write it. It is an
ordinary `withTenant`, never a read-only one.

## What saves no call

- **Indexes that lead with `tenant_id`.** Under row-level security every read of a tenant table is filtered by it. In one
  query of SSSB's study, an index that did not lead with it turned an index-only scan into an index scan with a filter. The generated app's
  `apps/starter/src/app-config/db/migrations/1002_items_keyset_index.ts` is the shape for a paged list:
  `(tenant_id, org_id, created_at desc, id desc)`.
- **Page sizes under 1 MiB.** A larger response fails, where `pg` would return it. `keysetPage` caps a page at 100 rows:
  keep a list's columns narrow, and fetch a large field one row at a time.
- **A minimum capacity above 0.** `SssbApp` keeps 1 for a production stack and 0 for any other, with no parameter for
  it. A paused cluster makes the first request wait for its resume, about 15 seconds or more (`data-api.md` in SSSB's
  runbooks, "A paused cluster").

## Left out

A first read sent beside the read of the caller's role, and thrown away if the role turns out otherwise, is not here: a
safe form has to settle the abandoned read without letting the refusal depend on it, and no route has been shown to need
it.
