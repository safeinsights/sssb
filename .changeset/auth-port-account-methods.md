---
'@sssb/kit': minor
---

### The auth port finds, un-invites, removes and deletes an account

**Kind.** seam

**Action.** required

**What changed.** `AuthPort` gains four methods for personal-data requests (ADR-0016): `findAccount(tenantSlug, { id }
| { email })`, `revokeInvites(email, orgSlugs)`, `removeFromOrgs(tenantSlug, userId, orgSlugs)` and
`deleteAccount(tenantSlug, userId, orgSlugs)`. Each is confined to the tenant it is given, and none authorizes
anything.

**To adopt.** A test double of your own typed as `AuthPort` needs the four methods: it no longer compiles without them.
The setting that says what an erasure does to the provider's account has its own entry.
