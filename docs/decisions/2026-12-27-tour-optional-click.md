# An optional tour click, and a selector resolving to its first shown match

2026-12-27 · `feat/tour-optional-click` · safeinsights/sssb#1223

A tour script could not open a folded nav menu only where it is folded, so an adopter's app turned `hiddenPress` off at
phone width. `['click', selector, { optional: true }]` is skipped with no miss when nothing matching is shown, and
`click`, `move` and `type` take a selector's first shown match, else its first.

- **"Shown" is defined once**, `whyUnshown` in `packages/kit/src/demo-static/tour/shown.ts`: a box with width and
  height, not `visibility: hidden`, no `display: none` and no `hidden` here or above, or a label of it that is. The
  driver calls it, and the walk's `hiddenPress` watcher sends its source into the page, so they agree. Opacity is not
  part of it (something fading in is shown); the watcher adds its opacity rule through the function's `also` argument.
- **A match that is not shown is taken only once the page is at rest.** A menu that the click before opened may not be
  drawn yet, and pressing the hidden sidebar link would then be exactly the fault. A selector list, or a selector with
  more than one match, is also waited for until the action's deadline.
- **An optional click waits for a target that is not on the page** (1 s), and for one that is there but not shown, only
  until the page is at rest, so a desktop layout pays a few frames.
- **`optional` is on `click` only.** A skipped `type` or `select` would leave the story saying something that did not
  happen, and a `move` points at what the narration names. Add it to another action when a script needs it.
- **A skipped optional click leaves no trace.** The bar and the report name misses, and a skip is not one. A skip that
  should not have happened is not always a miss at the next action either: a selector with no shown match falls back to
  its first, and a press there is failed by the walk's `hiddenPress` watcher.
- **The click guard** (a viewer's click on the step's advance target is Next) takes every leading optional click and
  the first one after them, so on a wide layout the link is still Next.
- **The showcase's invite tour** visits the Team page in its second step, opening the burger only below `md`; a
  static-demo spec walks it to that step at 390 px and 1440 px with every watcher on. The ticket tour is unchanged: it
  keeps the Simulator's panel open across steps, which covers a phone's page whatever the nav does (safeinsights/sssb#750).
- **The pill sits above the bar.** It was pinned 76 px up, the bar's height on a wide screen, so on a phone a tour
  that collapsed the panel could not open it again (a miss, "under the tour bar").
- **Before and after "first shown match"**: see the pull request for the tour specs run on both.
