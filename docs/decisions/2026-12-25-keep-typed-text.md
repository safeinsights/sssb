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
  render it causes. A part that hydrates later (a Suspense boundary's) is looked for each frame, for ten seconds at most.
- **It leans on one thing React does not document**: that a field React manages has `value` defined on the element itself,
  which is how React notices a change and how this tells a hydrated field. If that goes, the text is lost as before, and
  `keep-typed-text.test.tsx` and `apps/showcase/tests/e2e/typed-before-hydration.spec.ts` fail.
- **Not checkboxes, switches or selects.** Their `onChange` often saves at once, and a browser may restore a pressed one
  by itself on a reload, which would then save what nobody asked for.
- **The caret is put back in a microtask**, after React's own write of the field, which moves it to the end.
