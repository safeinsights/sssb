---
'@sssb/create': minor
---

### The starter's routes refuse cross-site and non-JSON mutations

**Kind.** scaffold

**Action.** required

**What changed.** Security fix (GHSA-v68v-v74w-f9cr). The starter's `withPortErrors` (`src/app/api/respond.ts`) now
takes the request and runs `refuseCrossSite` first, every route passes its request to it, and `refuseNonJson` is gone.
A workspace generated before this release has the old `withPortErrors`, which the conformance suite's
`authz-mutations` check now fails on every mutating route.

**To adopt.** Apply the `@sssb/kit` entry's "To adopt" to `src/app/api/respond.ts` and to each route under `src/app`
that calls `withPortErrors` (`auth/org`, `auth/signout`, `auth/dev-signin` and `items` in a generated app, and every
route of your own). In `auth/signout/route.ts` and `auth/dev-signin/route.ts`, drop the `refuseNonJson` call: in the
dev sign-in, `if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })` stays the first line and
`return withPortErrors(request, async () => …)` follows it. SSSB's repository has both files at this release, under
`apps/starter/src/app/api/`.

**Now deletable.** `refuseNonJson` in `src/app/api/respond.ts`.
