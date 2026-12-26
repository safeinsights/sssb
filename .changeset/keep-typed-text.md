---
'@sssb/kit': patch
---

### Text typed before a page has loaded is kept

**Kind.** none

**Action.** none

**What changed.** On a slow connection, what a person typed into a form before the page's scripts had run was wiped once
they did, and the form then said the field was empty. It is now kept, with the caret where it was: `ThemeProvider`
(`@sssb/kit/components/theme-provider`) hands it to the field's own `onChange`, once, as the page hydrates. So that
handler also runs for text the browser itself put in a field before then (restored after a reload, or filled in), and a
field nobody touched hears nothing. Not kept: what is added to a `<textarea>` the server had already filled, and a
checkbox or a switch pressed early.

**Now deletable.** In your e2e specs, a retry around `fill` that is there only because typed text went missing after a
navigation. Keep the ones around a press: a press before the page hydrates still reaches no handler.
