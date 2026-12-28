# Doctor lists test names from less, gives CI 600 s, and says when it ran out of time

2026-12-28 · `fix/doctor-listing-timeout` · safeinsights/sssb#1303

`sssb doctor` stopped a `vitest list` at 120 s, so a slow runner failed a passing app and said its conformance tests
"would not run".

**Measured** (this repository, `VITEST_MAX_WORKERS=4`, on a loaded machine, Vitest 4.1.12). Finding which files a
config runs (`--filesOnly`) takes about 0.5 s. Listing test names imports every file it lists:

| Listing of test names | Every file of the app's projects | The conformance suite alone |
| --------------------- | -------------------------------- | --------------------------- |
| showcase              | 10.1 s, 627 tests in 78 files    | 2.3 s, 68 tests in 1 file   |
| starter               | 4.2 s, 166 tests in 17 files     | 2.3 s, 69 tests in 1 file   |

The suite's test names were identical either way. So doctor now gives Vitest a file filter: the app's
`src/sssb.conformance.test.ts` for the unit checks, its `tests/contract/` directory for the contract checks, the only
files `ownTests` takes a name from. What a config would run is still decided by the config: a file it excludes is not
listed with a filter either. Discovery (`--filesOnly`) is not filtered.

**What doctor no longer catches**, accepted: a test file elsewhere that throws as it is collected, and a `globalSetup`
or `setupFiles` that fails in a project holding none of the listed files (an app's `-routes` project). Both fail the
unit run itself. Keeping the second would mean importing a file from every project for no name doctor reads.

**600 s under `sssb ci`**, 120 s elsewhere, `SSSB_DOCTOR_VITEST_TIMEOUT` over both. Doctor waits out one limit at most,
and the jobs that run it have 30 and 45 minutes. **No input on `app-checks.yml`:** the listing that passed 120 s was of
every test file, and five times that limit, over a listing of far fewer, leaves no case for one.

**A stopped listing is "could not tell".** It still fails, and is titled by the limit and the variable, never by the
tests it did not reach. The launcher marks its own stop with a file, since Vitest may exit with any code, 124 included.
