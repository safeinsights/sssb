# The kit's writes in an app's own changes ask for no types, and more of its reads are one call

2026-12-29 · `feat/fewer-data-api-calls` · part of safeinsights/sssb#1369, with safeinsights/sssb#1291 and safeinsights/sssb#1382

On the RDS Data API every statement, begin and commit is an HTTPS call, and a new server asks Postgres once for the
parameter types of each statement that does not cast them all. Counted on the contract suite's Data API emulator.
**Nothing was timed on AWS.** The counts are each function's own, without the auth port's read of the session's team.

## Which writes cast their values, and which do not yet

Cast now: the statements that ride in an app's own changes, or that run on every request carrying a personal token. On
a warm server nothing changes. This takes up part of what `2026-12-27-one-call-describe.md` left.

| Write, on a new server                                            | Before | After |
| ----------------------------------------------------------------- | -----: | ----: |
| An audit row in a transaction of its own                          |      6 |     4 |
| A job submitted, with its audit row                               |     10 |     6 |
| A job's move, its webhook event with no endpoint to take it       |     16 |    11 |
| One webhook event queued, or 200 deliveries of them               |      9 |     6 |
| A notice in the bell                                              |      6 |     4 |
| A personal token checked                                          |      8 |     5 |
| Then, for one not found live: looked up, and its refusal recorded |  6 + 6 | 4 + 4 |
| An app's create with its audit row, its insert uncast             |      9 |     8 |

(The last row is the budget test's, which counts the team's read too.)

Not cast, until the spike in safeinsights/sssb#1369 says whether a write can be described and run in one call: that would
make each of these casts save nothing, and each is a chance to convert a value without a word. "Now" has the gain from
their audit row alone. The last column is worked out from the statements they send, not run.

| Write, on a new server                                   |   Before |     Now | If all cast |
| -------------------------------------------------------- | -------: | ------: | ----------: |
| Create, switch or delete a webhook endpoint              |        8 |       7 |           5 |
| Set a notification preference                            |        6 |       6 |           4 |
| Accept an agreement; set a team's name or time zone      |        8 |       7 |           5 |
| `ensureTeamSchedule`                                     |       10 |      10 |           6 |
| Mint a token, and under `revoke-least-recently-used`     |   10, 12 |   9, 11 |        6, 7 |
| Revoke one's own token                                   |        8 |       7 |           5 |
| `revokePersonalTokensIn`, one token                      |       15 |      14 |           9 |
| Approve a command-line login; trade its code for a token |   12, 12 |  11, 11 |        7, 7 |
| Device login: start, approve, poll                       | 6, 10, 8 | 6, 9, 8 |     4, 6, 5 |
| `transitionPersonalDataRequest`, with its audit row      |        8 |       7 |           5 |

- `family.lockKey` is among them: only mints, login approvals, `revokePersonalTokensIn` and the single-tenancy set-up take it.
- A personal-data request's move is the least plain of them: one UPDATE whose text varies with the fields it sets, with
  `CASE … ELSE NULL` branches that decide what an erasure forgets.
- `markNotificationsRead`, the other token revocations and the opening of a personal-data request are left too, and were
  not all counted, as is all that only the scheduled tick waits for.

## How a wrong cast is kept out

A cast to another type than the column's may convert a value and say nothing: `date` for a `timestamptz` drops the time.

- **Postgres is asked.** `kit-writes.contract.test.ts` takes each statement these writes send, removes its casts, has
  `public.sssb_describe` infer the types, and compares. A value with no cast fails it too, which is how the audit row's
  NULL detail was found uncast while this was written. In the list of an `INSERT … SELECT` Postgres infers nothing from
  the column, so there the cast is compared with the column's type in the catalog.
- **Values are stored both ways and compared**, on the simulated database's engine, `pg` and the Data API: nulls, an
  instant to the microsecond, JSON holding a JSON-looking string, text that looks like SQL.
- **An absent job payload is left out of the insert**, never cast: a cast makes it a NULL, where the column has a default.

## A large batch is not cast

A statement holds at most 65,536 characters on the Data API. How many an audit row takes depends on what is bound: a time
from a port that has a clock, as the simulated one has, is longer than the database's own. At their longest, 200 rows are
62,658 characters uncast, 140 are 61,358 cast, and 150 are 65,808 cast. So a lot of up to 140 rows is cast, and a larger
one is sent as before, 200 rows to a statement. Refused: lots of 140 for all, which would cost a list of 1,000 three more
calls every time to save one describe now and then.

Webhook deliveries follow the same rule at 200 rows, 47,603 characters cast. A full lot of 250 would be 59,504, which fits,
but `webhooks.contract.test.ts` keeps an insert under four fifths of the limit.

## The reads (safeinsights/sssb#1291)

Each now passes `{ readOnly: true }`. None is called with a transaction of the caller's open, and none reads what its own
transaction wrote. What two statements of one ordinary `withTenant` share is `now()` alone: under READ COMMITTED each
already sees what has been committed by then.

| Read                                                          | Who waits for it                                          | New server |  Warm |
| ------------------------------------------------------------- | --------------------------------------------------------- | ---------: | ----: |
| `listAuditActorIds`                                           | The activity list's first page, and each page of a search |      6 → 1 | 4 → 1 |
| `auditActorActsIn`                                            | Each page of the activity list filtered by an actor       |      6 → 1 | 4 → 1 |
| `listEndpointsForOrg`                                         | The team page's webhook endpoints card                    |      6 → 1 | 4 → 1 |
| `listPersonalDataRequestsOfPerson`                            | "Your data" on the profile; an operator's search          |      6 → 1 | 4 → 1 |
| `listOpenPersonalDataRequests`                                | The operators' list                                       |      6 → 1 | 4 → 1 |
| `listServiceJobs`                                             | A service caller's poll                                   |      6 → 1 | 4 → 1 |
| `listJobs`: the jobs, then their timelines                    | An app's jobs page                                        |      8 → 2 | 5 → 2 |
| `listPersonalTokens`                                          | The profile's personal tokens                             |      8 → 1 | 5 → 1 |
| `jobKindAndOrg`: the job, then whether a later attempt exists | The notice of a job's end                                 |      8 → 2 | 5 → 2 |

- **`listPersonalTokens` is one statement now.** Its two shared `now()`, which read-only statements do not, so a token that
  expired between them could be listed twice. A row number among the live ones and among the ended ones keeps every live
  token and the newest hundred ended.
- **`endpointForOrg` and `jobForOrg` stay in an ordinary `withTenant`.** Each is asked just before a change that names its
  row by id alone, and is all that keeps the change to the team's own. They would answer the same read-only; what a
  change rests on was kept out of this on purpose.

`data-api-budget.contract.test.ts` holds the counts as they are now, but for the "not cast" table's. `tenant-read.contract.test.ts`
holds each read to literal answers on every engine, and passes over the reads as they were before.

## A job payload that is not an object (safeinsights/sssb#1382)

Found while measuring: `submitJob` handed its payload to the driver as it was, and an array is a Postgres array to both
`pg` and the Data API driver. It is encoded as JSON now, and so is the payload a retry copies. A string stays what it was:
JSON text. The kit's other JSON columns were read for the same fault, and have none: webhook payloads and event kinds,
notices, audit details and the replay's entries all go through `family.json`, a schedule's `spec` and an acceptance's
`metadata` are objects by their types.

**Later the same day,** the spike answered: leave these casts and add no more
(`docs/decisions/2026-12-29-one-call-writes.md`).
