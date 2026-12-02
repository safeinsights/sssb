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
belongs to an org outside your tenant's, and under a single tenancy only when the account's claim names your tenant.
`SssbApp` checks the value at synth, and the server at boot.

**To adopt.** Nothing, unless you want erased accounts deleted from your identity provider: set
`params.auth.accountErasure: 'delete'` in `config/params.ts`, and only if your app owns its provider instance (never on
one shared with another product).
