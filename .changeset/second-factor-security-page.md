---
'@sssb/kit': minor
---

### The starter's security page, its menu links, and the demo's second factor

**Kind.** scaffold

**Action.** optional

**What changed.** The starter gains a security page, `src/app/[locale]/(protected)/security/` (`page.tsx` and `security-glue.tsx`): a person sets up an authenticator app, is shown backup codes once, and can replace the codes or remove the app, proving it is them again first. Simulated mode runs `SecurityScreen` over the Simulator's routes; real mode loads `RealSecurityScreen` with `import()`. The header's user menu links to it (`onSecurity` in `header-glue.tsx`, `securityHref` on `RealUserMenu` in the protected layout). The static demo's world keeps each person's second factor in memory: the sign-in asks a person with an authenticator app for a code (`world.signIn` now answers a challenge instead of signing in, and `world.verifySignIn` takes the code), the shell has a `security` route and menu item, and the Simulator's People tab shows the app's current code. `DemoWorld` gains `verifySignIn`, `secondFactorState`, `secondFactorClient` and `authenticatorCode`, and `signIn` may return a challenge. The security screen reads the state again when a proof step is cancelled. The starter's demo size budget moves from 840000 to 920000 bytes, for the screen and its QR code.

**To adopt.** Optional. To offer the page in an app generated earlier, copy the starter's `src/app/[locale]/(protected)/security/` directory into the app, then in `header-glue.tsx` pass `onSecurity={() => window.location.assign(`/${locale}/security`)}` to `UserMenu`, and in the protected layout pass `securityHref={`/${locale}/security`}` to `RealUserMenu`. An app with a profile page passes `onSecurity` and `secondFactor={user.secondFactor}` to `ProfileScreen`. For a static demo built on `DemoShell`, nothing is needed beyond upgrading; an app that calls `world.signIn` itself may get a challenge back, and passes `onVerify={world.verifySignIn}` to `PeoplePicker`. In real mode, turn on the identity provider's authenticator-app and backup-code strategies first.

**Now deletable.** A hand-written page or component that walks a person through adding an authenticator app and backup codes over the identity provider's hooks, and a demo sign-in that never asks for a second factor.
