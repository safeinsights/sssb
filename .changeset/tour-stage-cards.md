---
'@sssb/kit': patch
'@sssb/create': patch
---

### A tour can show an email, a job or an actor at work as a card over the app

**Kind.** seam

**Action.** optional

**What changed.** Three new tour actions (`@sssb/kit/demo-static/tour/contracts`) put a card over the blurred app, so a
tour shows what the world did without sending the viewer into the Simulator panel:
`['showEmail', { to, subject? }]` (an email the world sent, `to` a seed person id or an address, `subject` a piece of
its subject), `['showJob', kind]` (a job of that kind, followed live, its card carrying
`[data-testid="tour-stage-job"][data-status]`) and `['showActor', { actor, titleKey, job? }]` (one of the app's actors,
with the entries its log writes from the moment the card opens, and the job it works). A card shows only a row its
step's own Next made, by its place in the list (Back shows it again); one that never arrives, or that the engine cannot
tell apart (the step's Next reset the world), is a miss. It stays up until the
step ends, and its Continue is Next. `useTours`' `stage` source takes `mail` and `jobs`, and `DemoWorld.mail` has
`all`, every caught email; both hosts SSSB ships pass them. `/sssb:new-tour` describes the actions.

**To adopt.** Replace a step that opens a Simulator tab to point at the result of the previous Next, such as
`script: [['panel', 'mail'], ['expectText', '[data-testid="mail-list"]', '…']]`, with
`script: [['showEmail', { to: 'person-…', subject: '…' }]]`; for a job,
`['showJob', 'kind']` then `['expect', '[data-testid="tour-stage-job"][data-status="completed"]']`. Put the action in
the step right after the Next that caused it, and give that step no `spotlight`. A tour that picks a Mantine combobox
option should scope its selector to the open dropdown (`:not([style*="display: none"] *)`): closed dropdowns stay
mounted, so a bare `[data-combobox-option][value=…]` can land on another row's.

**Now deletable.** A tour step that opens the Mail, Jobs or Actors tab only to watch the result of the step before.
