---
'@sssb/kit': patch
---

### Mount the operators' personal-data routes from the kit

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/server-lib/personal-data-operator-handlers` ships the operators' side of personal data,
which was only in SSSB's demonstration app: the list of open requests, finding a person by address, approving, pausing,
resuming, a copy or an erasure for someone, the held notice's page, and finding an agreement acceptance again by
address. A team admin may use the pause and the held notice, nothing else. Each is judged by the authorization scan in
the kit, as a route of your own would be, and each refuses a method other than its own (a `GET` handler takes `HEAD`).

**To adopt.** In an app with operators, mount each as a one-line re-export under `src/app/api/personal-data/`:

```ts
// requests/route.ts
export { openRequestsGET as GET } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// requests/[id]/route.ts
export { heldNoticeGET as GET } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// requests/[id]/approve/route.ts
export { approveErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// requests/[id]/pause/route.ts
export { pauseErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// requests/[id]/resume/route.ts
export { resumeErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// find/route.ts
export { findPersonPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// people/export/route.ts
export { copyForPersonPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// people/erase/route.ts
export { eraseForPersonPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
// acceptances/route.ts
export { findAcceptancesPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
```

Each file holds its one export. Don't mount them under a fixed org source: they refuse everyone there.

**Now deletable.** Routes copied from SSSB's demonstration app whose bodies compose `sessionScope` or `requireScope`,
`authorize` on `PersonalDataRequest`, then the list, the lookup, `moveErasure`, `pauseRequest`, `askForCopy`,
`askForErasure` or `findErasedPseudonyms`, and the tests of those bodies.
