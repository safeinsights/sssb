---
'@sssb/kit': minor
---

### Name people by id, from the people directory, under either org source

**Kind.** seam

**Action.** optional

**What changed.** `loadPeopleNames(deps, user, ids, { appPeople?, authorizedByApp? })`, from the new
`@sssb/kit/server-lib/people-names`, names up to 500 people by id in the session's own team. Under the identity
provider's organizations it authorizes `Membership` read, then names from the current member list, the people
directory of that team (former members included, on the team's own records), and last the app's own `appPeople`.
Under a fixed org source, where SSSB's `Membership` rule cannot tell your admins from anyone else, it reads the
directory and `appPeople` only for a caller that passes `authorizedByApp: true` after authorizing on a subject of its
own; without it, it refuses `none` and names nobody for `restricted`, as before. `loadAuditActors` takes the same
options with `ids`, the actors of the rows on the page; without `ids` it is unchanged. `chainDirectories`
(`@sssb/kit/core/people-directory`) composes readers. An erased person's pseudonym is never looked up.

**To adopt.** Pass the page's actor ids to `loadAuditActors(deps, user, { ids })`: ids your server read from the
team's own rows, never ids a request sends, since the directory would tell whoever asks whether a person ever acted in
the team. On a fixed org source, authorize the page or route on a subject of your own first (your own admins, from your
own data; not `Membership`, which under `restricted` admits every signed-in person), then
`loadAuditActors(deps, user, { ids, appPeople, authorizedByApp: true })`, where `appPeople` is a
`PeopleDirectoryReader` (`@sssb/kit/core/people-directory`) that names your own people by id from your own table and
keeps to the `scope` it is handed (that tenant, that team).

**Now deletable.** A hand-rolled lookup that names audit actors from your own people table and rebuilds the
`AuditActors` map yourself: hand your table to `loadAuditActors` as `appPeople` instead.
