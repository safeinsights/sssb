---
'@sssb/kit': minor
---

### `AuthUser` says whether the person's email address is verified

**Kind.** seam

**Action.** required

**What changed.** `AuthUser` and the identity provider's view of a signed-in person (`ProviderIdentity`) now carry
`emailVerified: boolean`: true only when the identity provider has verified the person's primary address. The Clerk
adapter reads it from the primary address's verification status, `verified` exactly, and is fail-closed: an
unverified, expired, failed or unknown status, a missing verification, and an account with no primary address are all
`false`. A verified secondary address does not count. `MemberStanding` (what `auth.getMember` answers for a person who
arrived without a session) carries it as an optional field, absent meaning `false`; `auth.listMembers` does not,
since Clerk's member list does not say and one call per member would. The fake adapter reports `true` for every
seeded person, and a person accepting an invitation; a seed person that sets the new optional `SeedPerson.emailVerified`
to `false` is unverified, so a simulated world can exercise the refusing path. The guide has a new rule: anything
granted by email address checks `emailVerified`.

**To adopt.** `AuthUser` has a new required field, so a test double or stand-in that builds one needs
`emailVerified: true` (or `false`, to test the refusal), and so does a hand-written `ProviderIdentity`. Where your app
grants anything by email address (an admin pre-authorizing a person by address, a role taken up at sign-in), check
`user.emailVerified` before the lookup by address and refuse when it is `false`, as the guide's authorization section
now says. An app that grants nothing by address needs nothing more.
