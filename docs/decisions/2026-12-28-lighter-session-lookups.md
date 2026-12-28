# The lookups load no Kysely, and a fixed org source's team is one read

2026-12-28 · `fix/lighter-session-lookups` · safeinsights/sssb#1315, safeinsights/sssb#1313

## The lookups load no Kysely (safeinsights/sssb#1315)

`packages/kit/src/db/typed-value.ts` built its casts from `expressionBuilder()`, imported from Kysely. A static demo
bundles the app's abilities seam, so a seam that looks a tenant up carried Kysely with it. Measured on builds of the
starter's demo:

| The starter's demo                                         |          Before |           After |
| ---------------------------------------------------------- | --------------: | --------------: |
| As it is, with no lookup in its seam                       | 1,043,609 bytes | 1,043,609 bytes |
| With an exported function that calls `tenantIdForSlug`     | 1,081,852 bytes | 1,043,609 bytes |
| With `tenantIdForSlug` kept in the demo, whatever calls it | 1,082,128 bytes | 1,043,888 bytes |

In the second row nothing in the demo calls the function, so the bundler now drops it with its lookup. Before, it could
not drop the call at the top of `typed-value.ts`.

- **The cast is made from the builder Kysely hands the query's own callback**, `where((eb) => …)`. The module takes types
  alone. A builder made on first use would still be bundled wherever the demo keeps a lookup.
- **The statements are the same text**, compared for every lookup and for the three writes that use the casts, so the
  Data API's calls are the same: the casts stay, and nothing is described that was not.
- **`tests/tooling/static-demo-bundle.test.ts` holds it**, for `tenant-lookup`, `org-lookup` and `session-scope`.
- **Which other `@sssb/kit/db/*` modules load Kysely?** Bundled alone for a browser, `agreements` no longer does (it
  loaded it only through the lookups). `audit`, `audit-list`, `inbound-email`, `jobs`, `jsonb`, `keyset`,
  `notifications`, `org-name`, `org-time-zone`, `person-eraser`, `webhooks` and `with-tenant` each do, at about 41 KB,
  for the `sql` tag, and `migrate` at 106 KB. A rule in an abilities seam that reads the app's own
  rows does so through the `db` it is handed, and needs none of them. `personal-data`, `schedules` and the proofs need Node, and bundle for no browser.

## `sessionOrgOf` reads the tenant and the team at once (safeinsights/sssb#1313)

Where no row was kept for the user, `sessionOrgOf` now makes the joined read a first sighting's home org makes
(safeinsights/sssb#1256). Both call one function, `orgBySlugs` (`packages/kit/src/db/org-by-slugs.ts`), internal to
the kit. A list under a fixed org source is 3 calls on a new server, not 4, and 2 on a warm one, not 3, which
`data-api-budget.contract.test.ts` holds. The showcase's own count of its ticket queue, whose stand-in for the auth port
reads no team row either, fell by the same call. This closes what `2026-12-27-session-org-from-binding-read.md` left.

- **`authorize` rests on what the lookups note, so the notes are held to be the same.** A test runs the two lookups and
  `sessionOrgOf` on each path and compares what the noting functions were told: the tenant and its team, a team two
  tenants name alike, a team only another tenant has, a tenant with no such team, no tenant, a person in no tenant, a
  person in no team. Others rename a team off its slug and give the slug to a second one, and give a team its row between
  the joined read and the lookups.
- **One path costs a call more.** The joined read finds nothing where the tenant or the team has no row, and only the two
  lookups can note which. So that session, whose routes answer 404, makes 3 calls where it made 2 (2 where it made 1, with
  no tenant). Refused: one read that starts from the tenant and joins the team if there is one. It would note everything
  in one call, but apps' tests mock the two lookups, and only a fallback to them lets those mocks go on answering.
- **The row is checked against both slugs before it is answered.** `orgBindingsForSlugs` reads every tenant when it is
  handed no tenant slug. `AuthUser` always has one, but a user object a caller built without one must not be answered
  with a team of that slug somewhere.
- **Do apps' route tests reach `sessionOrgOf` with the two lookups mocked? Yes**: 17 test files of
  the two apps and 3 of the kit's did, and failed with `No "orgBindingsForSlugs" export is defined on the mock`. A mock that adds
  `orgBindingsForSlugs: async () => []` sends `sessionOrgOf` on to the two it already mocks. An app's tests need the
  same line, so the changeset is a `minor` whose action is required.
- **`sessionTenantOf` is unchanged**: it was one read.
