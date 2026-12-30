---
'@sssb/kit': patch
'@sssb/create': patch
---

### A tour step that shows the app closes the Simulator's panel, or a phone's viewer sees nothing of it

**Kind.** none

**Action.** none

**What changed.** At a phone's width the Simulator's panel takes nearly the whole width, so a tour step that lights or
presses something in the app, with the panel left open, does it out of sight and can count a light as `(covered)`. The
`panel` action's description and the plugin's `/sssb:new-tour` now say to start such a step with `['panel']`, which
collapses it: a tour of yours that leaves the panel open on such a step can add it. The tour engine also no longer counts
the Simulator's pill as `(under a fixed footer)` where the pill is painted over an app's tall footer, so a later
`['panel', tab]` step can reopen the panel there.
