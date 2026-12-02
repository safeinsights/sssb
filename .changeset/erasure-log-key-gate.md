---
'@sssb/tools': minor
---

### The deployment check accepts the erasure log's key only on the server's own role

**Kind.** seam

**Action.** required

**What changed.** `@sssb/tools`' deployment check (`secretGrantProblems`, run by `sssb ci synth`) accepts a read of the
erasure log's key only for the secret the server function's `ERASURE_LOG_KEY_SECRET_ARN` names, only in a policy attached
to the server's own role (a role no other function shares), and only when that secret is created in the stack with a
generated value. A grant to the Migrator or another function, a secret named by another function's variable, or an
imported secret now fails it.

**To adopt.** Nothing on `SssbApp`. A stack of your own that grants the key elsewhere, or names its server function with
a logical id that does not start with `Server`, fails the check: grant the read on the server's role alone.
