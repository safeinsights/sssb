---
'@sssb/kit': minor
---

### The security screen runs on Clerk in real mode

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/adapters/real/security-form` exports `RealSecurityScreen`, the security screen over Clerk's client: a person sets up an authenticator app (with backup codes shown once), removes it, and replaces their backup codes, each removal and replacement only after proving it is them on the screen's own step, never Clerk's. A person who already held backup codes when setting up an app is given a new set as the set-up finishes, so codes issued before a removal stop working, and removing the last factor retires a set the identity provider keeps. `RealUserMenu` takes an optional `securityHref`, which adds a security entry to the header menu. The `real-auth-provider` conformance check now counts the security form, so a page that renders it needs `RealAuthProviders` in a layout above it.

**To adopt.** In real mode, render `RealSecurityScreen` from `@sssb/kit/adapters/real/security-form` (loaded with `import()` when `!isSimulated`) on a page under the layout that mounts `RealAuthProviders`, passing `initial={user.secondFactor}` for the signed-in user (optional: SSSB's adapters always set it, and left out the screen opens on no factor). A page reads only the session, so it imports nothing else for this. `onChanged` is a function, which a server page cannot hand a client component: to refresh the page after a change, render `RealSecurityScreen` from a client component of your own that passes it. Pass that page's path to `RealUserMenu` as `securityHref`. In the Clerk dashboard, enable the authenticator application and backup code multi-factor strategies.

**Now deletable.** A hand-written enrolment page over Clerk's `createTOTP`, `verifyTOTP`, `disableTOTP` and `createBackupCode`, or a page that embeds Clerk's `<UserProfile>` only for its security section.
