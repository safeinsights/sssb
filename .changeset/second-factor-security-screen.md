---
'@sssb/kit': minor
---

### A security screen for setting up, removing and renewing a second factor

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/components/auth/security-screen` exports `SecurityScreen({ client, initial, onChanged? })`: a person sets up an authenticator app (a QR code, its secret as text, a code that proves the app has it), is shown backup codes once, and can remove the app or replace the codes, proving it is them again whenever the client asks. It is vendor-free and takes a `SecondFactorClient` (`@sssb/kit/ports/second-factor`) as a prop. `initial` is optional: left out, the screen opens on no factor, as an absent `AuthUser.secondFactor` reads. The sign-in's second step (`SecondFactorStep`) now normalises a backup code before it reaches the identity provider, as the backup-codes panel shows it: lower case, with spaces and hyphens taken out, where it used only to trim the ends; a real-mode app whose provider issues codes with capitals or hyphens should check a sign-in with one before upgrading. `UserMenu` takes an optional `onSecurity`, a "Security" item between Profile and Sign out. `ProfileScreen`'s Security card is now a status line and a Manage button, shown only when the app passes `onSecurity` (and optionally `secondFactor`): the placeholder card ("arrives in a later slice") and its `data-testid="security-soon"` are gone, so an app that passes neither sees no Security card, and a spec of its own that looked for that test id finds nothing. `qrcode.react` joins `@sssb/kit`'s dependencies, and the framework catalog gains the `auth.security*`, `auth.confirmIdentity*`, `profile.securityStatusOff`, `profile.securityStatusOn` and `profile.securityManage` keys in English and Spanish and loses `profile.securitySoon`.

**To adopt.** Nothing is required. To offer the screen, mount `SecurityScreen` on a page of your own (from `@sssb/kit/components/auth/security-screen`) with a `SecondFactorClient` and, optionally, the person's state (`initial={user.secondFactor}`), pass `onSecurity` to `UserMenu` and `ProfileScreen` to link to it, and pass `onChanged` to refresh what the page shows.

**Now deletable.** A hand-rolled page that walks a person through adding an authenticator app, showing its QR code and one-time backup codes, over an identity provider's own hooks.
