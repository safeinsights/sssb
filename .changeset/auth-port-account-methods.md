---
'@sssb/kit': minor
---

### The auth port finds, un-invites, removes and deletes an account

**Kind.** seam

**Action.** required

**What changed.** `AuthPort` gains five methods for personal-data requests (ADR-0016): `findAccount(tenantSlug, { id }
| { email })`, which throws `AmbiguousAccountError` (`@sssb/kit/ports/errors`) when two accounts of the tenant hold the
address; `revokeInvites(email, orgSlugs)`, which revokes the pending invitations to one address (`email` is a single
string, not a list) in each of the given orgs; `memberOrgs(tenantSlug, userId, orgSlugs)`, which of the given orgs the account
belongs to; `removeFromOrgs(tenantSlug, userId, orgSlugs)`; and `deleteAccount(tenantSlug, userId, orgSlugs)`. Each is
confined to the tenant it is given, and none authorizes anything. An erasure calls `revokeInvites` once per address
and team, a few calls at once, so a double must not lose a revocation when two calls overlap.

**To adopt.** A test double of your own typed as `AuthPort` needs the five methods: it no longer compiles without them.
The setting that says what an erasure does to the provider's account has its own entry.
