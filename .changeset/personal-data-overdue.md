---
'@sssb/kit': patch
---

### The scheduled tick says what personal-data work stays due

**Kind.** operator

**Action.** optional

**What changed.** The scheduled tick's answer (the cron route's JSON) now says how far its personal-data windows moved
after drains that overran (`personalDataShiftMs`, 0 to 4000), how many exports it left unclaimed with too little of
the tick left for a copy (`exportsLeftForTime`), and, in `personalData` and `personalDataExports`, how many of the due
requests it listed have been due for a day or more (`overdue`, a lower bound), whether or not it ran them. While any
are, every tick logs a warning: `SSSB personal data: N request(s) have been due for a day or more`.

**To adopt.** To be told when a person's erasure or copy of their data waits for days, put an alarm on that warning
in the server's log (a CloudWatch metric filter on the server function's log group, say), or on `overdue` in the
route's answer if something reads it.
