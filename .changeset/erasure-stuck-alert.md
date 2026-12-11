---
'@sssb/kit': patch
---

### The operators are told when a personal-data erasure keeps failing

**Kind.** seam

**Action.** optional

**What changed.** An erasure that has been tried five times without finishing, its last run failing at a step, or
that has waited a day for the replay after a backup restore (`last_error` `erase.replay`), is still retried, and its
next run now tells the tenant's operators once, while the tick has time for it, with a new framework notification kind, `personal-data.erasure-stuck`, naming the request and
the failing step's code but never the person. It records a new audit verb, `personal-data.erasure-stuck`, as the mark
that it was reported, with how many operators were told (`told`), and logs a warning on every run that starts after
one of its failures, whether or not the tick has time left to report it, so an alarm on the server's log sees it for as
long as it stays stuck (a failing erasure runs every six hours; one waiting for the replay, on every tick). Under a fixed org source there are no operators, so only the event and the warning
say it. Nobody can turn the notice off: a person's notification preferences ignore it, and the preferences grid does
not offer it. Two `last_error` codes change so that a failure reads as one: a release at the tick's deadline
that keeps its attempt (straight after another with nothing done) is now `erase.deadline.kept`, and a precheck's "not
yet" whose reason is not a code, or is one of the run's own failure codes, is stored as `precheck.not-yet` (it was
`precheck`).

**To adopt.** SSSB now owns `personal-data.erasure-stuck` as an audit verb and a notification kind. If your app's
`AppAuditAction` or notification kinds already use that name, rename yours: a row with a framework verb is labelled with
SSSB's text, and your `details` hook is not asked about it. To be paged rather than shown a notice, alert on the
server's log line `SSSB personal data: erasure <id> keeps failing`. A query or alarm on `last_error` that matches
`precheck` now matches `precheck.not-yet`, and one on `erase.deadline` misses `erase.deadline.kept`.
