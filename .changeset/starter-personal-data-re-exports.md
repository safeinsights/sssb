---
'@sssb/create': patch
---

### The generated app's personal-data routes re-export the kit's, and its `respond.ts` maps errors with the kit

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's five personal-data routes are one line each, and its `src/app/api/respond.ts`
maps port errors with `mapPortError` and re-exports `readJsonObject` from `@sssb/kit/server-lib/route-respond`, which
also ships `requireUuidParam` for a route with an `[id]` segment.

**To adopt.** In `src/app/api/respond.ts`, keep your `withPortErrors` opening with the cross-site guard's two lines,
map your own errors first, then call the kit's `mapPortError`. Delete your own `InvalidPayloadError` and `readJsonObject`
when you do and import the kit's: a bad body that throws your class is not mapped by `mapPortError`, and becomes a 500.

```ts
import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'
import { mapPortError } from '@sssb/kit/server-lib/route-respond'
export { readJsonObject, requireUuidParam } from '@sssb/kit/server-lib/route-respond'
```

The generated app re-exports only `readJsonObject`: keep `requireUuidParam` in yours while routes of your own import it
from `respond.ts`.

**Now deletable.** In `respond.ts`, the port-error mapping lines `mapPortError` covers, and local copies of
`readJsonObject`, `requireUuidParam` and `InvalidPayloadError`.
