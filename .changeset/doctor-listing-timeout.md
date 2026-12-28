---
'@sssb/tools': patch
---

### `sssb doctor` no longer fails a passing app because its test listing was slow

**Kind.** none

**Action.** none

**What changed.** `sssb doctor` now lists test names only from the files that can prove a check
(`src/sssb.conformance.test.ts` and `tests/contract/`), so it no longer imports every test file of an app to do it.
Each `vitest list` under `sssb ci`, and so under the reusable `app-checks.yml`, now has 600 s instead of 120 s. A
listing that does run out of time is reported as that, with the limit and `SSSB_DOCTOR_VITEST_TIMEOUT`, never as tests
that "would not run". A test file elsewhere that throws as it is collected no longer fails doctor, nor does a failing
`globalSetup` of a project that holds none of those files; your unit run fails on either.
