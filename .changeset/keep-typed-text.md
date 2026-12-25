---
'@sssb/kit': patch
---

### Text typed before a page has loaded is kept

**Kind.** none

**Action.** none

**What changed.** On a slow connection, what a person typed into a form before the page's scripts had run was wiped once
they did, and the form then said the field was empty. It is now kept, with the caret where it was, in every text field
of every page: `ThemeProvider` (`@sssb/kit/components/theme-provider`) hands it to the field's own `onChange` as the page
hydrates. That handler therefore runs once for a field typed in early, or filled by the browser before then, as it does
for any other change. A checkbox or a switch pressed early is left as it was.

**Now deletable.** In your e2e specs, a retry around `fill` that is there only because typed text went missing after a
navigation. Keep the ones around a press: a press before the page hydrates still reaches no handler.
