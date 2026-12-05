---
'@sssb/kit': minor
'@sssb/tools': patch
---

### A person who still needs a second factor can set one up, and is told so everywhere

**Kind.** scaffold

**Action.** required

**What changed.** For `params.auth.secondFactor`. The security page moves from `(protected)` to a new `(account)`
group whose layout turns nobody away, and serves a person whose session lacks a required factor: the screen says one is
required, offers set-up, then a code from the new authenticator app (`SecondFactorClient.verify()`, the step-up's
check) to continue in the same session, with "Sign in again to finish" beside it as the fallback (and alone for a person
whose one factor is a phone), and returns them to `returnTo`. The sign-in page sends such a person there, and `respond.ts` answers
`SecondFactorRequiredError` with 401 `{ error: 'second-factor-required' }` and `SecondFactorStepUpError` with 403
`{ error: 'second-factor-step-up', maxAgeMinutes, enrol }`. `SecurityScreen` takes `pending` and
`homeHref`, `AccountRefused` takes `reason` and `securityHref` (given no reason, it now names both causes, another
site's account or a missing second factor, and links to the security page), and real mode has `RealPendingSecurityScreen`
(`@sssb/kit/adapters/real/pending-security-screen`). The static demo's world takes a `secondFactor` option. The
starter gains a `second-factor-required` Playwright project on a server of its own, which serves a production build:
a local `pnpm test:e2e` now builds the app once. The security page no longer carries the app's header. `sssb remove-items` (`@sssb/tools`) follows the starter's
static demo, which takes the option from `?second-factor=all`.

**To adopt.** Required for an app that turns the setting on; the security page's move is required either way by the
`second-factor-page` check. Copy the starter's `src/app/[locale]/(account)/` directory in place of
`(protected)/security/`. In `signin/page.tsx`, before showing a refusal:

```ts
const refusal = await auth.refusal?.()
if (refusal?.reason === 'second-factor-required') {
    redirect(`/${locale}/security?returnTo=${encodeURIComponent(target)}` as Route)
}
```

Pass the reason on to the refusal screen, or it no longer says the account belongs to another site: `<AccountRefused
reason={…}>` in your glue, `<RealAccountRefused reason={refusal.reason} />` in real mode.

In `src/app/api/respond.ts`, before the `AuthRequiredError` line:

```ts
if (error instanceof SecondFactorRequiredError) {
    return Response.json({ error: 'second-factor-required' }, { status: 401 })
}
```

and, before the `ForbiddenError` line:

```ts
if (error instanceof SecondFactorStepUpError) {
    return Response.json(
        { error: 'second-factor-step-up', maxAgeMinutes: error.maxAgeMinutes, enrol: error.enrol },
        { status: 403 },
    )
}
```

Add `secondFactor: 'off' as const` to `params.auth` in `config/params.ts`. A spec that signs out from the security
page goes back to the app first (`security-home`). The e2e project is optional: copy it from the starter's
`playwright.config.ts` with `tests/e2e/second-factor-required.spec.ts`.

**Now deletable.** A layout or client guard of your own that sends people without a second factor to the security page.
