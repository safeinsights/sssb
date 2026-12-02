---
'@sssb/create': patch
---

### The dev sign-in asks for a second factor's code

**Kind.** scaffold

**Action.** optional

**What changed.** A generated app's `src/app/api/auth/dev-signin/route.ts` passes an optional `{ code, kind }` through to `devSignIn` and answers anything but a completed sign-in with a non-2xx status: 401 `{ status: 'needs-second-factor', factors }`, 401 `{ status: 'refused', reason }` for a code that was not taken, 429 for too many wrong codes. `src/app/[locale]/signin/picker-glue.tsx` reads the challenge with `pickerChallenge` and wires `PeoplePicker`'s `onVerify` to the same route, so a person who has set up an authenticator signs in with a code from it or a backup code.

**To adopt.** Before the people of your simulated world can set up a second factor, copy both files from SSSB's repository at your release, or make the same change in your own: in the route, read `code` (a string of at most 64 characters) and `kind` (`'authenticator'` or `'backup'`) from the body, pass `{ code, kind }` as `devSignIn`'s second argument, return `{ ok: true }` only for `status: 'complete'`, and return the result itself otherwise, with status 429 for `too-many-attempts` and 401 for the rest; in the glue, resolve `onPick` with `pickerChallenge(await response.json()) ?? false` when the response is not ok (`pickerChallenge` answers `null` for a body that is not a challenge, which `onPick` does not take), and pass an `onVerify` that posts `{ personId, code, kind }` and answers `true` on success, `'too-many-attempts'` on a 429 and `false` otherwise. Until you do, such a person's pick goes on to the page it was going to, still signed out: never signed in without a code.
