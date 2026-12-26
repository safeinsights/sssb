# ThemeProvider hands React the text typed before hydration

2026-12-25 · `fix/text-before-hydration` · safeinsights/sssb#1214

Text typed into a server-rendered field before React hydrated it was lost: measured with the page's scripts held back, on
all seven forms tried (the home page's, a ticket's, a personal token's, the profile name's, an invitation's, the team
name's, a webhook endpoint's), in Chromium and in WebKit. React leaves the text in the field when it hydrates and tells
nobody, so the form's state still holds the server's value, and the field's next render writes that over the text.

- **One place, not one hook a form.** The cause is React's, not a form's. A hook would have fixed the kit's forms and left
  every form an app has to remember it. `ThemeProvider` is the one client component of SSSB's that every page of every app
  sits in (the conformance suite's `theme-provider` check), so an app gets this with the upgrade and changes nothing.
- **A replayed change, not a disabled form.** Keeping fields off until the page hydrates loses nothing either, but makes a
  person wait for a field they can see. The replay sets React's record of the value back to the server's and sends the
  `input` event it missed, so the field's own `onChange` runs, validation and all.
- **In a layout effect of the provider's last child**, which runs after every field of that hydration and before any
  render it causes, on a page being hydrated alone. Each frame after that, for ten seconds at most, it looks for fields
  that hydrate later (a Suspense boundary's, or a document still arriving) and tells again a form that did not hear: React
  drops an event sent to a part of the page that is still waiting for something.
- **Touched is judged against what an untouched field would hold**, never against `defaultValue`. A browser cleans a value
  to fit its field: a textarea's `\r\n` becomes `\n`, an address loses its spaces, a date or a number that is none becomes
  empty. The first version compared with `defaultValue`, and so changed, or emptied, fields nobody had touched; an
  independent review found it before it was released, in Chromium and WebKit alike.
- **It leans on two things React does not document**: that a field React manages has `value` defined on the element itself,
  and React's record of that value (`_valueTracker`), which says whether React heard. Without the first the text is lost as
  before; without the second it is told once and not again. The tests fail in either case.
- **Still lost**: what is added to a `<textarea>` the server had filled, which React resets as it hydrates it; and, as
  before this, what is typed beside something that takes over ten seconds to load, or only after React has taken the field
  on but not the part of the page it is in.
- **A form that did not hear is told four times a second**, not every frame, since anything else on the page that listens
  for `input` hears each of those events.
- **Not checkboxes, switches or selects.** Their `onChange` often saves at once, and a browser may restore a pressed one
  by itself on a reload, which would then save what nobody asked for.
- **The caret is put back in a microtask**, after React's own write of the field, which moves it to the end.
