---
'@sssb/kit': patch
---

### Mount the person's own personal-data view and copy request from the kit

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/server-lib/personal-data-handlers` ships route handlers that an app mounts with a one-line
re-export instead of a copied route: the person's own "Your data" view (`ownDataGET`) and their request for a copy of
their data (`askForOwnCopyPOST`). The rest of the personal-data routes follow. `@sssb/kit/server-lib/route-respond`
ships what they answer through: `withPortErrors` (the cross-site guard, then the port errors as HTTP), `mapPortError`,
`readJsonObject`, `requireUuidParam` and `refuseOtherMethod`. The conformance suite's `authz-mutations` check follows
such a re-export into the kit and judges the kit's own handler by the rules it judges a route by (it reaches
`authorize(...)` with the session's caller, and a mutation opens with the cross-site guard), with no exemption, so a
route of the same name that an app writes itself is judged on its own body, as before.

**To adopt.** Replace a route's body with the re-export, under the verb the handler's name ends with:

```ts
// src/app/api/personal-data/route.ts
export { ownDataGET as GET } from '@sssb/kit/server-lib/personal-data-handlers'
```

```ts
// src/app/api/personal-data/export/route.ts
export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
```

A kit handler answers any other method 405 (a `GET` handler also takes `HEAD`, which Next serves with it). It answers through the kit's `withPortErrors`, not your
`src/app/api/respond.ts`: a mapping or log line you added to yours does not run on that route. A route whose body you
changed (another answer, a check of your own) stays yours: keep it.

**Now deletable.** A copied personal-data route whose body is `withPortErrors` around `auth.requireUser()`,
`requireScope`, `authorize` on the person's own `User`, then `selfViewFor` (the view) or `askForCopy` (a copy), once
its file is the one-line re-export.
