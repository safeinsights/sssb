---
'@sssb/kit': patch
---

### The operators are told when a personal-data erasure keeps failing

**Kind.** none

**Action.** none

**What changed.** An erasure whose run has spent five attempts without moving on and fails again, or that has waited a
day for the replay after a backup restore (`last_error` `erase.replay`), is still retried, and its run now tells the
tenant's operators once, with a new framework notification kind, `personal-data.erasure-stuck`, naming the request and
the failing step's code but never the person. It records a new audit verb, `personal-data.erasure-stuck`, as the mark
that they were told, and logs a warning each time it tells them. Under a fixed org source there are no operators, so
only the event and the warning say it. The kind appears in every person's notification preferences beside the other
personal-data kinds. An erasure waiting for the replay now keeps the `next_run_at` of the first run that left it to
the replay, so the row says how long it has waited.
