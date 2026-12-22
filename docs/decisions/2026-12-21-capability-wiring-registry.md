# A maintainer registry of the capabilities an app must wire

2026-12-21 · `test/capability-wiring-registry` · safeinsights/sssb#864

Capabilities kept landing with wiring that only the reference app had (the bell, safeinsights/sssb#565; team
schedules; webhook endpoints, safeinsights/sssb#1115), and an adopter's agent then copied code and helpers from it.
`tests/tooling/capability-wiring.ts` now lists every capability SSSB ships that does nothing until the app wires it,
each with a one-line kit handler, a plugin command, or the open issue that will give it one (`gap`), and where the
starter wires it or why it does not. `tests/tooling/capability-wiring.test.ts` holds it to the tree. Decided here:

1. **Maintainer-only, not shipped.** The registry lives in `tests/tooling/`, outside `packages/kit`'s `files`, so it
   takes no changeset and adds nothing to `@sssb/kit`'s surface. Its only reader is SSSB's own test: an adopter's
   gates (the conformance suite's `webhook-endpoints` check, say) judge the adopter's app, while this judges the kit's
   offer, which only changes in this repository. A TypeScript module rather than JSON, so its shape is typed and each
   entry can say why in a comment.
2. **What counts as a kit route handler is mechanical**: an export of any published subpath (a key of the exports map,
   read from its source) whose name ends in an HTTP verb (`inviteToTeamPOST`). Each must be named by exactly one entry.
   That catches a new handler in an existing module as well as a new `*-handlers` module, and needs no list of module
   names to keep. A handler that is a wrapper's result (`withWebhookSecret(() => scheduledTickResponse())`) is named
   by the functions its one line calls.
3. **A known gap is a named exception, never a silent one.** An entry with neither a handler nor a command fails unless
   it names an issue in `gap`; one that has a handler or a command and still names a gap fails too, so an entry moves
   off its gap in the change that fixes it. The test cannot see whether the issue is still open (it runs hermetically).
4. **The starter is checked both ways.** A mount the registry lists must exist and name one of its entry's kit modules,
   and every starter route that mounts a kit route handler must be listed under that handler's entry, so the registry
   cannot claim wiring the generated app lacks, or miss wiring it has.
5. **A command counts as wiring when it exists**, not by what it says. `notification-preferences` is wired only by
   `/sssb:new-notification-kind`, which points at the reference app's route to copy; the registry accepts it, with a
   comment, because a stronger rule (the command must name a handler) would have nothing to name there.
6. **Out of scope**: routes whose code is the app's own (its domain's, `api/health`, `service/` routes over
   `withServiceCaller` and the machine-upload helpers, its own Simulator actors), and registrations of the app's own
   vocabulary (entities and job, notification and webhook kinds, tours, presets), which the plugin's `new-*` commands
   cover and the conformance suite checks.

Gaps found and filed (each a P3 `adoption-friction` feature): the profile (safeinsights/sssb#1172), a team's time zone
(safeinsights/sssb#1173), the inbound email webhook (safeinsights/sssb#1174), the CodeBuild job-completion webhook
(safeinsights/sssb#1175), the simulated upload target (safeinsights/sssb#1176), accepting agreements
(safeinsights/sssb#1177) and page-view analytics (safeinsights/sssb#1178). Two already had issues: the team activity
list (safeinsights/sssb#1164) and the Simulator's dev ticker (safeinsights/sssb#152). The operators' personal-data
screens have one-line handlers, but their client glue is still the reference app's (safeinsights/sssb#493), which the
registry records in a comment and does not check.
