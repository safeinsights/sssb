# The showcase's tours close the Simulator's panel before they show the app

2026-12-29 · `fix/showcase-on-a-phone` · safeinsights/sssb#747, safeinsights/sssb#1365

safeinsights/sssb#747 reported the ticket tour's step 2 light counted as covered at a phone's width, and supposed the
tickets card was taller than the room above the bar. It is not the bar: the miss is the light's own check of what is
drawn over the middle of its target (`isCovered`), not one of the covers a reveal names (`coverOf`: the bar, a fixed
header or footer). What it found there is the Simulator's panel, 360 of 390 px wide, open over the page for every step
of the tour. The tickets card behind it was squeezed to 42 px.

- **The tour is what was wrong.** The `panel` action collapses the panel, and the invite tour already used it before a
  step on the app. So the showcase's two tours now do the same, and fold their nav as the invite tour did. On a desktop
  the panel closes for those steps too, and opens again for the steps about it.
- **The ticket tour's step 4 keeps the panel open**: its narration starts with the intake log, which a desktop shows
  beside the desk. A phone shows the log there, not the new ticket, and the desk from step 5.
- **A target taller than the room above the bar needed nothing**: it is already lit by what is in view (`inBand`, held
  by `reveal.test.ts` and `spotlight.test.tsx`), and a covered target still misses.
- **One thing in the engine did change.** With the panel closed, a later step reopens it by the Simulator's pill, which
  sits above the bar, over an app's tall footer there (`tour-scroll.spec.ts`'s). The reveal keeps every target clear of
  such a footer, and no scroll moves the pill, so it counted the pill as covered. For the kit's own Simulator chrome
  painted over what is pinned at the foot, only the bar counts now; under it, it still misses (`reveal.test.ts`).
- **The engine does not close the panel by itself.** That would spare each tour the step, and would change what every
  app's tour does: that is safeinsights/sssb#1398.
