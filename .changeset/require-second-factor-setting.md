---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### A deployment can require a second factor of every session, or of some

**Kind.** operator

**Action.** optional

**What changed.** `params.auth.secondFactor` (the server's `AUTH_SECOND_FACTOR`) says which signed-in sessions must
have passed a second factor. `'off'` is the default, and nothing changes. `'all'` requires it of every session. With
`{ some: { orgs?, roles?, people? } }`, a person's sessions need it when any scope matches any of their teams: `orgs`
(team slugs), `roles` (the person's role in a team) and `people: true` (the app's own rule,
`secondFactorRequiredFor`, exported from its abilities seam). A person covered in one team is covered in all of them,
since some of what a session reaches is the person's across teams. Under `some`, standing in the operator org, whose
manage-all reaches every team, always requires it. It is enforced in the auth port, on the server, from the
session itself: Clerk's factor-verification age (`fva`), never whether the person has set a factor up. A session
without one is nobody to the app, so every page, layout and API route treats it as signed out, and `requireUser`
throws `SecondFactorRequiredError` (a 401). Only the security page and the simulated enrolment routes reach the person
(`auth.pendingSecondFactor()`). A session passes only when the person also has a factor set up. Personal tokens
and inbound mail have no session and are not covered. `SssbApp` refuses a setting that is half there or means nothing:
`some` with no scope; under `orgSource: 'fixed'`, `orgs` or `roles`. The server refuses to start with `people: true`
when the app exports no rule.

**To adopt.** Leave it out (or `'off'`) to change nothing. To require it, set it in `config/params.ts`:

```ts
auth: { tenancy: 'multi', orgSource: 'provider', secondFactor: 'all' }
// or: secondFactor: { some: { orgs: ['ops'], roles: ['admin'] } }
```

Then turn on Clerk's authenticator-app and backup-code strategies (cutover row `auth-dev`). Turn it on only once your app's security page is reachable by a person without a second factor (out of `(protected)`) and its sign-in page sends such a person there, which this release's scaffold change describes: until then, they are sent to sign in and cannot get past it. To name people,
export `secondFactorRequiredFor` from `src/app-config/abilities.ts`
(`SecondFactorRule`, from `@sssb/kit/ports/auth`) and set `people: true`. Name people by user id, never by email, and
read through `ctx.db`: the module is bundled for the browser too, so it imports types only. Anything but `false`
requires a second factor. Before you mint a personal token, approve a command-line sign-in, or grant anything that
outlives the session, ask for a recent second factor where the setting covers the person:
`if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })` (the entry "Ask
for a recent second factor before a sensitive action").

**Now deletable.** A hand-rolled check of `hasSecondFactor(user)` in a layout that sends people to the security page
(it never covered API routes).
