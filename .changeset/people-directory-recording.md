---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### The people directory records people from their own sessions

**Kind.** operator

**Action.** optional

**What changed.** The auth port now records each signed-in person in the people directory (migration 0028), from
their own session, in the team it acts in: their name and, only while the identity provider says it is verified, their
primary address. A name that is the person's id or holds an `@` (an identity provider may put the address in place
of a missing name) is recorded as none. It writes at most once an hour per person per team per server process (at
once when the name or address changes), waits at most a second for the database, never fails a request over it, and
writes nothing while an erasure of the person runs or once the sighting is two minutes old. A session still owing
a second factor the deployment requires, a refused one, and a token or inbound-email caller are never recorded. Under
the identity provider's organizations it records a person with standing in a bound team; under a fixed org source,
nobody unless the app's `peopleDirectoryRecords` rule admits them (the seam entry in this release). New setting
`params.auth.peopleDirectory`, which `SssbApp` passes on as `AUTH_PEOPLE_DIRECTORY`: `'sign-in'` (the default) or
`'off'`, which records nothing.

**To adopt.** Nothing is required. The directory holds people's names and verified addresses: say so in your privacy
notice. An app that names people from a table of its own and wants none kept sets
`auth: { …, peopleDirectory: 'off' }` in `config/params.ts`.

**Now deletable.** What naming people from the directory replaces is under "Name people by id, from the people
directory, under either org source", in this release.
