---
'@sssb/kit': minor
---

### Ask for a recent second factor before a sensitive action

**Kind.** seam

**Action.** required

**What changed.** `requireRecentSecondFactor(user, { maxAgeMinutes })` (`@sssb/kit/server-lib/second-factor`) throws
`SecondFactorStepUpError` (`@sssb/kit/ports/errors`, a `ForbiddenError`) unless the session passed a second factor that
recently. It reads the session itself (Clerk's `fva`), never a fresh password, and carries `enrol` for a person with
nothing set up. `SecondFactorClient` gains `verify()`, which proves a factor now on SSSB's own screen and refreshes the
session. `useSecondFactorStepUp` (`@sssb/kit/components/auth/second-factor-step-up`) asks for the code in a dialog when a
call is answered 403 `second-factor-step-up`, then makes the call once more. `useRealSecondFactorClient()`
(`@sssb/kit/adapters/real/security-form`) is the real client outside the security screen. Where a deployment requires a second factor of the caller (`params.auth.secondFactor`), SSSB's personal-data helpers ask for one in the last ten minutes before a copy is asked for or downloaded, and before an erasure is asked for, approved or resumed. A `SecondFactorClient` of your own needs `verify()`.

**To adopt.** Required only for an app that turns `params.auth.secondFactor` on, whose personal-data routes now answer
the step-up: map the error in `respond.ts` (below) and send those calls through `useSecondFactorStepUp`. For the
download, which the browser navigates to, have the route answer `await stepUpForPersonalData(user)` alone (a 204) when
asked with `?check`, call that through `run(...)` first, then navigate. Elsewhere it is optional: before an action that outlives the session (a personal token, a command-line sign-in's approval, a role
granted), call it on the route's own path after `authorize(...)`:

```ts
requireRecentSecondFactor(user, { maxAgeMinutes: 10 })
```

In `src/app/api/respond.ts`, before the `ForbiddenError` line:

```ts
if (error instanceof SecondFactorStepUpError) {
    return Response.json(
        { error: 'second-factor-step-up', maxAgeMinutes: error.maxAgeMinutes, enrol: error.enrol },
        { status: 403 },
    )
}
```

In the component that makes the call, wrap it: `const { run, dialog } = useSecondFactorStepUp(client, { securityHref })`,
then `await run(() => fetch(...))`, and render `dialog`. The client is `useRealSecondFactorClient()` in real mode (loaded
with `import()`) and `simulatedSecondFactorClient()` (`@sssb/kit/adapters/fake/second-factor-client`) in simulated
mode.

**Now deletable.** A hand-rolled re-authentication before a sensitive action, or Clerk's reverification modal opened by
the app.
