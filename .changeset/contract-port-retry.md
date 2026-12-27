---
'@sssb/kit': patch
---

### A taken contract database port no longer fails the run

**Kind.** none

**Action.** none

**What changed.** The contract runner (`@sssb/kit/testing/contract`) tries another port when the one its embedded Postgres
was given is taken, at most five in all, and says so in the run's output. It also moves when the port is taken on only one
of `localhost`'s addresses, where Postgres would have started and the suite could have reached the other program. This
covers two apps' contract files starting at once on one port, which `VITEST_MAX_WORKERS` causes by overriding the
contract config's `fileParallelism: false`.
