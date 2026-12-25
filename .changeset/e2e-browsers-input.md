---
'@sssb/tools': patch
---

### The reusable workflow can install browsers other than Chromium

**Kind.** none

**Action.** none

**What changed.** The reusable workflow (`app-checks.yml`) takes an `e2e-browsers` input, the browsers its `e2e` job
installs, `chromium` by default. An app whose Playwright config has a project in another browser names it there
(`e2e-browsers: chromium webkit`). Without the input the same browser is installed as before; the Playwright cache's key
now holds the list, so the first run at the new pin downloads Chromium again.
