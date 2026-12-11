---
'@sssb/kit': patch
---

### The operators are told when a personal-data erasure keeps failing

**Kind.** none

**Action.** none

**What changed.** An erasure that has been tried five times without finishing, its last run failing at a step, or
that has waited a day for the replay after a backup restore (`last_error` `erase.replay`), is still retried, and its
next run now tells the tenant's operators once, while the tick has time for it, with a new framework notification kind, `personal-data.erasure-stuck`, naming the request and
the failing step's code but never the person. It records a new audit verb, `personal-data.erasure-stuck`, as the mark
that they were told, and logs a warning each time it tells them. Under a fixed org source there are no operators, so
only the event and the warning say it. The kind appears in every person's notification preferences beside the other
personal-data kinds. Two `last_error` codes change so that a failure reads as one: a release at the tick's deadline
that keeps its attempt (straight after another with nothing done) is now `erase.deadline.kept`, and a precheck's "not
yet" whose reason is not a code, or is one of the run's own failure codes, is stored as `precheck.not-yet` (it was
`precheck`).
