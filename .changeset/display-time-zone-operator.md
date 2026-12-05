---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### A deployment's display time zone: `params.ui.timeZone`

**Kind.** operator

**Action.** optional

**What changed.** `SssbApp` reads `params.ui.timeZone`, an IANA name such as `America/Chicago`, refuses one that is not
(and any key under `ui` it does not know) at synth, and sets `DISPLAY_TIME_ZONE` on the server. The server throws on a
`DISPLAY_TIME_ZONE` that is not a zone name. Left out, nothing is set and times render as before.

**To adopt.** To show times in one zone to everyone whose team and profile set none, add
`ui: { timeZone: 'America/Chicago' }` to `config/params.ts`. A deployment not built by `SssbApp` sets
`DISPLAY_TIME_ZONE` itself. `pnpm dev` reads `DISPLAY_TIME_ZONE` alone, not `params.ui.timeZone`: set it in your dev
environment to see the zone there. If your `config/params.ts` already has a `ui` block of its own and passes it to
`SssbApp`, move or rename its keys: `SssbApp` now refuses any key under `ui` but `timeZone` and `theme`.
