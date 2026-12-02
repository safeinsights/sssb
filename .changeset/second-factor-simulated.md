---
'@sssb/kit': minor
---

### The simulated identity provider sets up second factors, and its sign-in asks for one

**Kind.** seam

**Action.** optional

**What changed.** In simulated mode a person can now set up an authenticator app, remove it and renew their backup codes: `simulatedSecondFactorClient()` (`@sssb/kit/adapters/fake/second-factor-client`) is the `SecondFactorClient` over the Simulator's routes, which act on the signed-in person alone, check each code once, spend each backup code on use, and lock a person out for five minutes after five wrong codes. Removing the authenticator and renewing the codes always ask for a code first, and `SecondFactorChallenge` (`@sssb/kit/ports/second-factor`) makes that the type of their first answer, which is never `done`; `refused` gains the reason `too-many-attempts`. `devSignIn(personId, proof?)` (`@sssb/kit/adapters/fake/auth`) now answers how the sign-in ended: a person who has set up an authenticator is signed in only with a code it takes, and otherwise gets `needs-second-factor` with the factors to choose from, and no session. `PeoplePicker` takes an optional `onVerify(personId, kind, code)` and shows the second step when `onPick` resolves `{ secondFactor }`; `pickerChallenge(body)` reads a dev sign-in route's answer into that. The Simulator's People tab shows the current code of a person's authenticator, so the step can be walked without a phone. The Simulator's "become this person" and a demo preset's viewpoint still sign in without a code.

**To adopt.** Nothing is required until people in your simulated world set up a second factor. Then apply this release's scaffold change to your dev sign-in route and picker glue (the scaffold entry says how). A route that calls `devSignIn(personId)` and ignores its answer writes no session for such a person: they are never signed in without a code. Code that implements `SecondFactorClient` itself answers `removeAuthenticator` and `regenerateBackupCodes` with `confirm` or `refused` first.
