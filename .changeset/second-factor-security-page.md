---
'@sssb/kit': minor
---

### The starter's security page and its menu links

**Kind.** scaffold

**Action.** optional

**What changed.** The starter gains a security page, `src/app/[locale]/(protected)/security/` (`page.tsx` and `security-glue.tsx`): a person sets up an authenticator app, is shown backup codes once, and can replace the codes or remove the app, proving it is them again first. Simulated mode runs `SecurityScreen` over the Simulator's routes; real mode loads `RealSecurityScreen` with `import()`. The page passes the signed-in user's `secondFactor` through as it is and imports nothing for it. The header's user menu links to it (`onSecurity` in `header-glue.tsx`, `securityHref` on `RealUserMenu` in the protected layout). The starter's demo size budget moves to 980000 bytes (from 0.15.0's 910000), for the screen and its QR code on top of the personal-data screens.

**To adopt.** Optional. In simulated mode, apply this release's dev sign-in scaffold change (the route and the picker glue) first: without it, a person who sets up an app on the page is sent on still signed out at every later sign-in. To offer the page in an app generated earlier, copy the starter's `src/app/[locale]/(protected)/security/` directory into the app, then in `header-glue.tsx` pass `onSecurity={() => window.location.assign(`/${locale}/security`)}` to `UserMenu`, and in the protected layout pass `securityHref={`/${locale}/security`}` to `RealUserMenu`. An app with a profile page passes `onSecurity` and `secondFactor={user.secondFactor}` to `ProfileScreen`. In real mode, turn on the identity provider's authenticator-app and backup-code strategies first.

**Now deletable.** A hand-written page or component that walks a person through adding an authenticator app and backup codes over the identity provider's hooks.
