/**
 * `@sssb/kit/testing`: the conformance suite an app runs from its own tree (`src/sssb.conformance.test.ts`), so the
 * framework's checks hold against the app's own seam (ADR-0014 part 3). The checks it registers are data:
 * `@sssb/kit/testing/checks.json`. Beside it, `expectPersonErased`, which an app's own test uses to assert that an erasure
 * left nothing of a person in the tenant (./person-erased.ts).
 */
export { type AuditHooksScopedOptions, expectAuditHooksScoped } from './audit-hooks'
export { conformanceSuite } from './conformance/suite'
export { type ErasedAccount, expectPersonErased } from './person-erased'
