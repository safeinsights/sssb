# The smoke spec runs in WebKit too

2026-12-25 · `ci/webkit-smoke` · safeinsights/sssb#1207

Every Playwright project was Desktop Chrome, so nothing opened a page in WebKit, the engine of Safari and of every
browser on an iPhone. Decisions:

- **One project, one spec.** The showcase's `webkit` project runs `tests/e2e/smoke.spec.ts` alone, in the
  `e2e (showcase)` shard, which already takes every project but `destructive`. No new check name, so no ruleset change.
  The starter, the static demo and a phone's width stay unrun.
- **The smoke spec also fails on a page error.** It asserted only what the pages show, so a script that threw after they
  rendered passed. Seen to fail in WebKit against a production build with a `setTimeout` thrown from the home screen.
- **The workflow takes the browser list, it does not derive it.** `app-checks.yml`'s `e2e-browsers` input, `chromium` by
  default, is what an adopter with no other project keeps. Deriving it would mean loading each app's Playwright config to
  ask what its projects run in, for a list that changes about never. The list is in the Playwright cache's key. SSSB
  names `chromium webkit`, so its starter and `destructive` shards install WebKit's OS packages without using them.
- **`pnpm verify` leaves WebKit out.** `test:e2e` names its projects, so a checkout with only Chromium still passes.
  `pnpm --filter showcase test:e2e:webkit` runs it. A bare `playwright test` in the showcase now needs WebKit.
