---
'@sssb/kit': minor
---

### The static demo's world keeps each person's second factor

**Kind.** seam

**Action.** optional

**What changed.** The static demo's world (`@sssb/kit/demo-static/*`) keeps each person's second factor in memory. Its sign-in asks a person with an authenticator app for a code: `DemoWorld.signIn` may now answer a challenge instead of signing in, and the new `verifySignIn` takes the code. `DemoWorld` also gains `secondFactorState`, `secondFactorClient` and `authenticatorCode`; `DemoShell` has a `security` route and menu item, and its Simulator's People tab shows the app's current code. The security screen reads the state again when a proof step is cancelled.

**To adopt.** Nothing is required for a static demo built on `DemoShell`. An app that calls `world.signIn` itself may get a challenge back: pass `onVerify={world.verifySignIn}` to `PeoplePicker`.

**Now deletable.** A demo sign-in that never asks for a second factor.
