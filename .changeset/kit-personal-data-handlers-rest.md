---
'@sssb/kit': patch
---

### Mount the rest of the person's own personal-data routes from the kit

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/server-lib/personal-data-handlers` now ships every one of the person's own routes: beside
the view and the copy request, `downloadOwnCopyGET` (the link to their copy, with the `?check` step-up),
`askToBeErasedPOST` (the address typed in full) and `cancelErasurePOST` (their own while waiting or held; an operator's
any). Each keeps what the starter's route did.

**To adopt.** Replace each route's body with the re-export:

```ts
// src/app/api/personal-data/export/[id]/download/route.ts
export { downloadOwnCopyGET as GET } from '@sssb/kit/server-lib/personal-data-handlers'
// src/app/api/personal-data/erase/route.ts
export { askToBeErasedPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
// src/app/api/personal-data/requests/[id]/cancel/route.ts
export { cancelErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
```

Your own rules (a person who still owns live content, tokens to revoke at erasure) belong in the inventory's `precheck`
and `erase` hook. A route whose body you changed stays yours: keep it.

**Now deletable.** Copied bodies of `src/app/api/personal-data/**/route.ts` that compose `requireScope`,
`requestForRoute`, `authorize`, `askForErasure`, `moveErasure` or `redirectToCopy`, and the tests of those bodies (the
kit's own tests cover the handlers).
