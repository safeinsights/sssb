---
'@sssb/kit': minor
'@sssb/create': minor
---

### Tours can click what is only sometimes there

**Kind.** seam

**Action.** optional

**What changed.** A tour's click takes `{ optional: true }`, which skips it with no miss when nothing matching is shown.
`click`, `move` and `type` now resolve a selector to its first shown match (a box, not hidden), else its first, and the
walk's `hiddenPress` watcher judges "shown" the same way. An element carrying `hidden`, or inside one, is now seen as
not shown. The Simulator's pill and first-visit hint now sit above a running tour's bar where it is taller than 76 px, so a
tour can open the panel again on a phone.

**To adopt.** Nothing to change. A tour whose nav folds into a menu on a phone can say
`['click', '[data-testid="menu"]', { optional: true }]` and then click the link, whichever layout shows.

**Now deletable.** A `hiddenPress: false` in a tour spec for a folded nav, and attributes or harmless second targets
added so one script could work at both widths.
