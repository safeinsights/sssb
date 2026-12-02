---
'@sssb/create': patch
'@sssb/tools': patch
---

### The starter's profile page, and its personal-data routes

**Kind.** scaffold

**Action.** optional

**What changed.** A generated app has a profile page (`/<locale>/profile`, linked from the user menu) with a "Your data"
card, and the routes behind it under `src/app/api/personal-data/`: the person's own view, asking for a copy, downloading
it, asking to be erased with their address typed in full, and cancelling an erasure they started. `respond.ts` answers a
request found in another state than it needs (`PreconditionFailedError`) with 409, and gains `requireUuidParam`.

**To adopt.** An app generated before this release copies `src/app/api/personal-data/`, the profile page under
`src/app/[locale]/(protected)/profile/`, `src/components/profile-screen.tsx` and the two additions to
`src/app/api/respond.ts` from SSSB's repository at your release, and links the page from its user menu (`onProfile`, or
`profileHref` on `RealUserMenu`). The copy's ready email links to that page, and needs `PUBLIC_ORIGIN` set on the server to
carry a link.

**Now deletable.** A hand-written profile page that only offered erasure or a copy of a person's data.
