# The kit's single reads in one call, the bell in one statement, and a cheaper first sighting

2026-12-27 · `feat/fewer-calls-single-reads` · safeinsights/sssb#1265, safeinsights/sssb#1258, safeinsights/sssb#1256

Three savings in what a request makes on the RDS Data API, where every statement, begin and commit is an HTTPS call.
Counted on the contract suite's Data API emulator, with the auth port's binding read in each row but the last. **Nothing
was timed on AWS.** "Chain" is the longest run of calls made one after another, which is what the request waits for.

| Request                                               | Cold calls | Cold chain | Warm calls | Warm chain |
| ----------------------------------------------------- | ---------: | ---------: | ---------: | ---------: |
| The agreements gate                                   |     11 → 4 |      7 → 3 |      9 → 3 |      5 → 2 |
| Accepted agreements, preferences, team zone, or names |      7 → 3 |      7 → 3 |      5 → 2 |      5 → 2 |
| The bell's feed                                       |      4 → 3 |          3 |      3 → 2 |          2 |
| A first sighting                                      |    12 → 10 |      7 → 6 |          9 |          5 |
| A first sighting under a fixed org source             |    15 → 11 |      8 → 6 |    12 → 10 |      6 → 5 |

`data-api-budget.contract.test.ts` holds every row, and the read an acceptance makes (`readAgreement`), which costs what
the second row does now.

## Who waits for each read, and which moved (safeinsights/sssb#1265)

Each is one statement, and each now passes `{ readOnly: true }`. None is called with a transaction of the caller's open,
and none reads what its own request has just written.

| Read                                                 | Who waits for it                                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `listAgreementsForTenant`, `readAcceptancesForUser`  | A layout with an agreements gate: every signed-in page, side by side. The showcase's; the generated app has no gate |
| `readAgreement`                                      | The request that accepts an agreement, before its write                                                             |
| `listUserAcceptanceRecords`                          | The showcase's profile page, and the operators' search for an erased person's acceptances                           |
| `readPrefRows` (the issue's `listNotificationPrefs`) | The profile's preferences grid, and a notice's fan-out, once for each person told                                   |
| `orgTimeZone`                                        | The team page's time zone card. Otherwise a deferred email or SMS, and a job, which nobody waits for                |
| `readDirectory`, `readSightings`                     | The activity list, each time it names people the member list does not; the Simulator's People tab                   |

- **A page that shows times does not call `orgTimeZone`.** It calls `orgTimeZoneForSlugs`, which reads
  `organizations` outside any tenant's scope and was one call already.
- **The gate's two reads could already disagree**: each had a transaction of its own. They run as they did.
- **No read that `authorize` rests on moved to read-only work.** The session-org facts are noted by the lookups in
  `org-lookup.ts` and `tenant-lookup.ts`, which these are not.
- **The kit's other single reads stay as they are**, since the issue did not list them: safeinsights/sssb#1291.

## The bell: the count is a column of the list (safeinsights/sssb#1258)

The issue proposed the list as nested JSON beside the count, and asked whether one call a poll is worth a query that is
harder to read. This one is not: it is the page-and-total shape the recipe gives apps, so each row carries the unread
count as a scalar sub-select, which Postgres works out once for the statement.

- **Nothing is nested in JSON**, so instants, payloads and ids arrive as they did, and the trap the issue names is not met.
- **An empty list means a count of zero.** The unread rows are some of the person's rows, so when they have none, none is
  unread. That is what a list and its total cannot say in general (a later page may be empty), and why this needs no
  second query.
- **A caller that asks for no items still gets the count**: the query takes at least one row, and the function returns
  none of them.
- **The request waits no less.** The two calls ran side by side. What is saved is a call a poll, every 30 seconds in each
  open tab. The list and the count now also come from one snapshot.

## A first sighting (safeinsights/sssb#1256)

- **The home org is one joined read.** `homeOrg` asks `orgBindingsForSlugs`, which notes the tenant's row and the team's
  as the two lookups do. It cannot note that a tenant has no such team, since it finds nothing to name the tenant by. So
  where it finds nothing, the two lookups run as before, and note what they noted. That costs a deployment whose home org
  has no row one call more an attempt, and nobody else. A test holds both facts.
- **Every parameter of the two writes is cast**, to the column's own type, so a new server asks Postgres nothing about
  them. The two reads a sign-in makes only when its insert wrote nothing are not all cast.
- **The audit row and the budget are as they were**: two transactions side by side, each for up to a second. The longest
  chain inside that second was 8 calls, and is 6.

**Does an app's route test that mocks `tenantIdForSlug` and `orgIdForSlug` reach `homeOrg`?** No. It is reached only from
the configured auth port, under a fixed org source, for a person the app's rule admits. Every test in the two apps that
mocks either lookup mocks the auth port as well. In an app where one did reach it with a mock that lacks
`orgBindingsForSlugs`, both writes swallow the failure and log it, as they do any other, and the route's answer is the same.

## The proofs

`tenant-read.contract.test.ts` runs every read above on the simulated database's engine, `pg` and the Data API, against
literal answers: instants to the millisecond, a payload with nested values, another tenant's rows beside them. The same
test passes over the reads as they were before.
