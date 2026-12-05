---
'@sssb/kit': minor
'@sssb/create': minor
---

### Your screens ask for the second factor a sensitive action needs

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's screens now answer a step-up. Personal-data calls go through `run` from the new
`src/app/[locale]/step-up-glue.tsx`, which asks for a code in SSSB's dialog, and the copy download is checked first with
`?check` before the browser navigates to it. `RealSecondFactorClientBridge` (`@sssb/kit/adapters/real/security-form`)
hands the real client to a component that loads it with `import()`. The static demo asks for a recent second factor before a webhook endpoint or an invitation where it requires one. `YourDataSection`'s `onDownload` may return a promise, and a rejection shows the section's error; `WebhookEndpointsCard` keeps the form and says so when `onCreate` rejects (new copy `webhooks.createFailed`). The
starter's static-demo budget (`check:demo-size`) is 1010000, for the dialog (its `DEMO-SIZE.md` says why).

**To adopt.** Nothing while `params.auth.secondFactor` is off. Before you turn it on, required, since your
personal-data routes then answer a step-up that your screens must act on:

1. Copy the starter's `src/app/[locale]/step-up-glue.tsx`, and in your profile page pass `simulated={isSimulated}` and
   `locale` to the glue.
2. In the glue, send each personal-data `fetch` through `run(...)` and render `dialog`.
3. In the copy's download route, import `stepUpForPersonalData` from `@sssb/kit/server-lib/personal-data-routes`, and
   after your `authorize(...)` and before `redirectToCopy`, add:

```ts
if (new URL(request.url).searchParams.has('check')) {
    await stepUpForPersonalData(user)
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
}
```

4. In the glue's download, call `run(() => fetch(url + '?check', { cache: 'no-store' }))` and navigate only on a 204.

Do the same for any action of your own that asks for a recent second factor.

The real-mode path runs on code that has not been run against a real Clerk instance (cutover rows `auth-dev` and
`auth-second-factor`).

**Now deletable.** A hand-rolled "sign in again" step before a sensitive action.
