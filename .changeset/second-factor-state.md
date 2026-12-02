---
'@sssb/kit': minor
---

### AuthUser says which second factors a person has, and SSSB ships a pure-TypeScript TOTP

**Kind.** seam

**Action.** optional

**What changed.** `AuthUser` gains an optional `secondFactor` (`{ factors, backupCodes }`), read from the identity provider by both of SSSB's auth adapters and carried through a single tenancy and a fixed org source. `hasSecondFactor(user)` (`@sssb/kit/core/second-factor`) is the way to read it: fail-closed (absent means no factor) and backup codes never count, since a code only stands in for a factor. `@sssb/kit/core/totp` holds RFC 6238 time-based codes, base32 and the `otpauth://` URI in plain TypeScript, so one module runs on the server and in the static demo, and `@sssb/kit/testing/e2e` exports `totpCode` for a Playwright spec. `@sssb/kit/ports/second-factor` adds the types of `SecondFactorClient`, the browser-side port through which a person sets up and removes an authenticator app and renews their backup codes. Its `removeAuthenticator` and `regenerateBackupCodes` always begin by asking for proof (`SecondFactorChallenge`: `confirm` or `refused`, never `done`), and a refusal says `invalid-code`, `too-many-attempts` or `failed`.

**To adopt.** Nothing is required. To act on it, read `hasSecondFactor(user)` from `@sssb/kit/core/second-factor` on the user `auth.getCurrentUser()` or `requireUser()` returns, for example to ask a person without one to set one up. An app-supplied auth stand-in may leave the field out: it reads as no second factor. A Playwright spec that needs the current code for a secret imports `totpCode` from `@sssb/kit/testing/e2e`. The app guide (`pnpm exec sssb guide`) now says how to read it and where changes to it go: rerun the command and review the diff.

**Now deletable.** A hand-rolled TOTP or base32 helper, or an `otplib`-style dependency, used to check or generate authenticator codes.
