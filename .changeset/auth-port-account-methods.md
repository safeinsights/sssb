---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### The auth port finds, un-invites, removes and deletes an account

**Kind.** seam

**Action.** optional

**What changed.** `AuthPort` gains four methods for personal-data requests (ADR-0016): `findAccount(tenantSlug, { id }
| { email })`, `revokeInvites(email, orgSlugs)`, `removeFromOrgs(tenantSlug, userId, orgSlugs)` and
`deleteAccount(tenantSlug, userId, orgSlugs)`. Each is confined to the tenant it is given, and none authorizes
anything. A new auth setting, `params.auth.accountErasure` (`AUTH_ACCOUNT_ERASURE`), says what an erasure does to the
identity provider's account: `'keep'` (the default) leaves it and removes only your app's footprint; `'delete'` deletes
it, unless the account also belongs to an org outside your tenant's.

**To adopt.** Nothing, unless you want erased accounts deleted from your identity provider: set
`params.auth.accountErasure: 'delete'` in `config/params.ts`, and only if your app owns its provider instance (never on
one shared with another product). A test double of your own typed as `AuthPort` needs the four methods.
