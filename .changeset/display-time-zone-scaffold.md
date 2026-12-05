---
'@sssb/kit': patch
---

### The generated app shows times in the display time zone

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's locale layout (`src/app/[locale]/layout.tsx`) wraps its providers' contents in
`DisplayTimeZone`, its static demo (`src/demo-static/main.tsx`) gives `DisplayTimeZoneProvider` and next-intl the
deployment's zone, and `config/params.ts` has `ui: { timeZone: undefined as string | undefined }`.

**To adopt.** Apply the same three changes to your app by hand; the seam entry "A layered display time zone" shows the
layout's.
