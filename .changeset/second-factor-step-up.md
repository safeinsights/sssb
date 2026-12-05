---
'@sssb/kit': minor
---

### Ask for a recent second factor before a sensitive action

**Kind.** seam

**Action.** required

**What changed.** `requireRecentSecondFactor(user, { maxAgeMinutes })` (`@sssb/kit/server-lib/second-factor`) throws
`SecondFactorStepUpError` (`@sssb/kit/ports/errors`, a `ForbiddenError`) unless the session passed a second factor that
recently. It reads the session itself (Clerk's `fva`), never a fresh password, and carries `enrol` for a person with
no authenticator app (nothing set up, or a phone alone, which a step-up cannot ask for). `SecondFactorClient` gains `verify()`, which proves a factor now on SSSB's own screen and refreshes the
session. `useSecondFactorStepUp` (`@sssb/kit/components/auth/second-factor-step-up`) asks for the code in a dialog when a
call is answered 403 `second-factor-step-up`, then makes the call once more. `useRealSecondFactorClient()`
(`@sssb/kit/adapters/real/security-form`) is the real client outside the security screen. Where a deployment requires a second factor of the caller (`params.auth.secondFactor`), SSSB's personal-data helpers ask for one in the last ten minutes before a copy is asked for or downloaded, and before an erasure is asked for, approved or resumed. A `SecondFactorClient` of your own needs `verify()`.

**To adopt.** Required for an app with a `SecondFactorClient` of its own, which needs `verify()`, and for an app that
turns `params.auth.secondFactor` on, whose personal-data routes now answer the step-up: map the error in `respond.ts`
(the entry "A person who still needs a second factor can set one up, and is told so everywhere" gives the block) and
send those calls through `useSecondFactorStepUp`. For the download, which the browser navigates to, have the route
answer `await stepUpForPersonalData(user)` alone (a 204) when asked with `?check`, call that through `run(...)` first,
then navigate; the entry "Your screens ask for the second factor a sensitive action needs" walks through both.
Elsewhere it is optional: before an action that outlives the session (a personal token, a command-line sign-in's
approval, a role granted, an invitation, a webhook endpoint), ask for it on the route's own path after
`authorize(...)`, where the deployment requires a second factor of the person:

```ts
if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })
```

Called without the guard it is the stricter choice: it asks every person on that route, with the setting off too, and
sends one with no authenticator app to set one up first.

In the component that makes the call, wrap it: `const { run, dialog } = useSecondFactorStepUp(client, { securityHref })`,
then `await run(() => fetch(...))`, and render `dialog`. The client is `simulatedSecondFactorClient()`
(`@sssb/kit/adapters/fake/second-factor-client`) in simulated mode. In real mode it is `useRealSecondFactorClient()` in
a component that may import the real adapter; a component that loads it with `import()` (one that also serves
simulated mode) cannot call a hook of it, so it renders `RealSecondFactorClientBridge` from the same module and keeps the
client it hands back, as the starter's `src/app/[locale]/step-up-glue.tsx` does.

**Now deletable.** A hand-rolled re-authentication before a sensitive action, or Clerk's reverification modal opened by
the app.
