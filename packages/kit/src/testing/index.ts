/**
 * `@sssb/kit/testing`: the conformance suite an app runs from its own tree (`src/sssb.conformance.test.ts`), so the
 * framework's checks hold against the app's own seam (ADR-0014 part 3). The checks it registers are data:
 * `@sssb/kit/testing/checks.json`. Beside it, what an app's own tests prove with: `erasePerson`, which erases a person
 * (./erase-person.ts), and `expectPersonErased`, that nothing of them is left in the tenant (./person-erased.ts);
 * `runFanOut`, whom a change of the app's tells and what it says (./run-fan-out.ts); and `expectAuditHooksScoped`, that its
 * audit-list hooks keep to their reader (./audit-hooks.ts).
 */
export { expectAuditHooksScoped } from './audit-hooks'
export { conformanceSuite } from './conformance/suite'
export { erasePerson } from './erase-person'
/** @public */
export type { ErasePersonOptions } from './erase-person'
export { type ErasedAccount, expectPersonErased } from './person-erased'
export { runFanOut } from './run-fan-out'
/** @public */
export type { FanOutNotice, FanOutNotifier, FanOutOptions, FanOutResult } from './run-fan-out'
