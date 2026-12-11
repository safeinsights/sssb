---
'@sssb/kit': patch
---

### A tour can declare its cast and switch person through a cast switcher

**Kind.** seam

**Action.** optional

**What changed.** A tour definition (`@sssb/app-config/tours`, typed by `@sssb/kit/demo-static/tour/contracts`) may
declare `cast` (the seed people it uses, each with a role line from your catalog), `tabs` (the Simulator tabs it
needs), `focus.jobs` (the job kinds it is about) and `hideSimulator`. While it runs, the Simulator panel shows only those
people, tabs and jobs, with a count of the rest, and `hideSimulator` hides the pill (the tour bar's Simulator button
opens the panel). A new action, `['switchTo', '<seed person id>']`, in a step's `advance`, shows the cast as large
tiles over the blurred app, and the ghost cursor picks one: the pick is the People tab's own switch, so the app's state
matches. `SimulatorPanel` takes the running tour's `focus` and an `expandRequest`, and `useTours` a `stage` source;
both hosts SSSB ships pass them. A tour without these fields behaves as before.

**To adopt.** In a tour, add `cast: [{ person: 'person-admin', roleKey: 'tours.castAdmin' }]` (and the key to both
catalogs), then replace a step's `advance: [['click', '[data-testid="people-person-admin"]']]` with
`advance: [['switchTo', 'person-admin']]`. Add `tabs: [...]` listing every tab the tour's `panel` actions open: a tab
left out is hidden while the tour runs, and its `panel` action misses.
