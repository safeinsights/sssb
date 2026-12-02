---
'@sssb/kit': patch
'@sssb/cdk': patch
---

### What an erasure does to the identity provider's account

**Kind.** operator

**Action.** optional

**What changed.** A new auth setting, `params.auth.accountErasure` (`AUTH_ACCOUNT_ERASURE`), says what an erasure does
to the identity provider's account: `'keep'` (the default) leaves it and removes only your app's footprint (its
memberships of your teams, its invitations, the team it last had open); `'delete'` deletes it, unless the account also
belongs to an org outside your tenant's. Under a fixed org source (`params.auth.orgSource: 'fixed'`, a single tenancy)
your tenant has no provider orgs to place an account by, so `'delete'` deletes only an account whose tenant claim names
your tenant, and keeps one that claims none, which on a shared instance may be another product's user, as under
`'keep'`; set the claim on your people's accounts if you want theirs deleted. Under the provider's org source the
account's orgs decide, claimed or not. `SssbApp` checks the value at synth, and the server at boot.

**To adopt.** Nothing, unless you want erased accounts deleted from your identity provider: set
`params.auth.accountErasure: 'delete'` in `config/params.ts`, and only if your app owns its provider instance (never on
one shared with another product).
