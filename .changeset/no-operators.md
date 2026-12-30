---
'@sssb/kit': minor
'@sssb/create': minor
---

### An app can say that it has no operators

**Kind.** seam

**Action.** optional

**What changed.** `staffOrgSlug` in `src/app-config/abilities.ts` may be `null`: the app has no operators. No team's slug
then makes anyone one, and the `operator-team` check passes with no opt-out. A slug works as it did.

No code of yours stops compiling. SSSB reads the value and hands it back nowhere, so `staffOrgSlug` keeps the type your own
module gives it. If you set it to `null`, look at every place your code compares it: `null` equals a column or a field
that is `null`, so `team.slug === staffOrgSlug` is then true for a row with no slug, which in a rule of your own could
grant what it should not, and it compiles. Code that needs a string there stops compiling. In a generated app that is one test, `src/app/api/personal-data/personal-data-routes.test.ts`, which now holds
either way: copy this release's, `apps/starter/src/app/api/personal-data/personal-data-routes.test.ts` in SSSB's repository.

**To adopt.** Only if your app has no operators:

```ts
// src/app-config/abilities.ts
export const staffOrgSlug = null
```

Take the operator team and its people out of the seed, and drop the opt-out, `optOut: { 'operator-team': … }`. An app that
opted out and set a value no team's slug can be, as 0.43.0's notes said, keeps working. What SSSB leaves to operators then
has no one to do it, and no gate says so. In `src/app-config/personal-data.ts`, choose `selfErase: 'immediate'` or `'none'`:
under `'request'` a person's erasure waits for good, unless a route of your own approves it. Nobody is sent the notice of
an erasure that keeps failing either, so give `SssbApp` its `alerts`: its `ErasureStuckAlarm` then tells you. The guide's `personal-data` topic has the rest.

**Now deletable.** A placeholder slug such as `'(no operator team)'`, and the opt-out beside it.
