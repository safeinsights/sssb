# Tenancy stays for single-tenant apps, and its overhead is made small

2026-12-27 · `docs/tenancy-stays-single-tenant` · safeinsights/sssb#1236

**Decided by the maintainer:** an app with one tenant per deployment (`params.auth.tenancy` `'single'`) keeps
`tenant_id`, row-level security and `withTenant`, like any other. SSSB offers no fork, build flag or mode that skips
them. It cuts what they cost instead (safeinsights/sssb#1230, safeinsights/sssb#1232, safeinsights/sssb#1233). ADR-0004
stands.

## What tenancy costs

Measured 2026-12-27 at 0.40.3 (commit `3476ad29`), in a study that shipped nothing.

**RDS Data API calls.** Counted on the contract suite's strict emulator, with real Postgres behind it. SSSB's own
functions ran on its fixture's tables, in the order a trace of the code found for each request (real Clerk mode,
provider org source, one team); this was not a running app. Cold is a new dialect, with an empty type cache; warm is
the same one again.

| Request                                           | Cold calls | of which type lookups | Warm calls |
| ------------------------------------------------- | ---------: | --------------------: | ---------: |
| Items list (binding read, tenant, org, one page)  |         28 |                    21 |          7 |
| Item create (the same lookups, insert, audit row) |         32 |                    24 |          8 |
| Bell feed (binding read, tenant, list and count)  |         26 |                    19 |          7 |

The warm items list is three lookups (the auth port's binding read, `tenantIdForSlug`, `orgIdForSlug`), then begin,
the scope statement, the read and commit. **Four of the seven exist only for tenancy:** the tenant lookup, the scope
statement, and the begin and commit the scope needs. Without them it would be three, by subtraction: no tenant-free
SSSB was built. On a write the begin and commit would stay, since the row and its audit row share a transaction.

**`pg`.** Medians of 5,000 runs on embedded Postgres 18 over a loopback socket, through the real adapter: 10 tenants of
20,000 rows each, a page of 21 by `(org_id, created_at desc, id desc)`.

| What runs                                                    | p50 (ms) |
| ------------------------------------------------------------ | -------: |
| The read alone, autocommit, no RLS (tenant in the `WHERE`)   |    0.108 |
| `BEGIN`, the read, `COMMIT`, no RLS                          |    0.223 |
| `withTenant` today: `BEGIN`, scope, read under RLS, `COMMIT` |    0.292 |
| `tenantIdForSlug`                                            |    0.075 |

`withTenant` adds about 0.18 ms to the read on loopback: about 0.115 ms for the transaction, and 0.07 ms for the scope
statement and the policy. In a VPC that is roughly three more round trips. Timed apart, the policy costs about 0.003 ms
more than the same filter written by hand. On a narrower query (`id` alone, explained but not timed) the policy turned
an index-only scan into an index scan with a filter, since the index did not lead with `tenant_id`, which could tip the
plan of a larger query.

**Not measured.** Nothing touched AWS, so there is no Data API latency here; the estimates in the open issues assume
50 ms a call.

## What each alternative would give up

- **A fork without `tenant_id` and RLS.** It saves those four calls of a warm items list today, and none of that list's
  once the cuts below are in. Three of the four are the scope statement and its transaction, which are also what switch
  to `app_user`. So, unless it keeps that transaction to switch roles or adds a restricted login of its own, it gives up
  the least-privilege role every tenant read runs as (it cannot `TRUNCATE`, nor rewrite the audit trail) and the
  fail-closed answer to a query that skips `withTenant` (no rows, on a deployment). Either way it gives up the isolation
  proofs and the RLS coverage check, and a later move to more than one tenant becomes a data migration. Whoever forks
  also keeps a second schema and no longer takes SSSB's releases as packages.
- **A build flag in SSSB.** The same losses in the mode it switches to, and SSSB carries both: two shapes of every
  tenant table, and of the queries and proofs over them.
- **A single-tenant mode that keeps the schema and skips the scope.** A tenant table is `FORCE`d, so an owner that is
  neither a superuser nor exempt from row-level security reads no rows with no tenant set. The mode would have to set
  one some other way: as a default on the owner, so that the server runs with every privilege the owner has, or on a
  login role of its own, which needs a second secret and a second database handle (neither was tried). The one-call read
  below gets a tenant read into one call for both tenancies with neither.

## The cuts that make it small

None is built yet. The call counts after them are the study's estimates, not measurements.

- **safeinsights/sssb#1230, type lookups.** Describe a statement's parameters in one call, not three or five, skip the
  call where its casts already give every type, and share one describe in flight. The one-call describe, prototyped on
  the emulator, would take the cold items list from 28 calls to 12.
- **safeinsights/sssb#1232, the lookups.** Reuse the team and tenant the auth port's binding read already returns: up to
  two calls fewer on a request with a session (two for the items list, one for the bell feed), once routes call the new
  lookup.
- **safeinsights/sssb#1233, the transaction.** An explicit read-only tenant read in one autocommit call, through an
  SSSB function that runs as `app_user`: three calls fewer per read. An independent review accepted the design with
  conditions, recorded on the issue, and found it needs no exception to the RLS coverage check.

With all three, a warm items list is **2 calls**, fewer than the 3 a tenant-free SSSB would make with today's code, and
a cold one about 3, if one describe also gives the read its result types. A write keeps its transaction, where tenancy's
own share is then the scope statement. `pg` needs no work of its own: it would save about three round trips, typically a
few tenths of a millisecond each in a VPC (not measured there).
