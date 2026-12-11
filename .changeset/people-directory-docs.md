---
'@sssb/kit': minor
'@sssb/create': minor
---

### The people directory in the guide, and its switch in the generated app's params

**Kind.** scaffold

**Action.** optional

**What changed.** The app guide now says what the people directory keeps and how long ("Personal data"), what a fixed
org source authorizes on before `authorizedByApp` and what an `appPeople` reader keeps to ("Authorization"), and how an
audit page names its actors with `loadAuditActors(deps, user, { ids })` ("UI"). The generated app's `config/params.ts`
declares `auth.peopleDirectory: 'sign-in'`, the default, with a comment saying what `'off'` does.

**To adopt.** Rerun `pnpm exec sssb guide` and review the diff. In your `config/params.ts`, add under `auth`
`peopleDirectory: 'sign-in' as const` (or `'off'`, if your app names people from a table of its own and wants no
directory kept); left out, `SssbApp` sets nothing and the framework records people as they use the app. Say in your privacy notice
that the app keeps each person's name and verified address per team until they are erased.

**Now deletable.** Nothing.
