# What the auth port remembers follows the simulated world

2026-12-28 · `fix/simulator-memories-and-emulator` · safeinsights/sssb#1260

A Simulator reset gives the world new ids and a restored snapshot brings old ones back, while the server keeps running
with what it remembers writing. `adapters/world-epoch.ts` counts the worlds.

- **A resolved session carries the world it was resolved in** (`SeenSession.world`, taken as its resolution begins).
  The people directory and the sign-in recorder write nothing for a world that has gone: its row's ids went with it,
  and the person's next request is recorded.
- **The other three memories are keyed on the world, not cleared when it moves**: refused org bindings
  (`adapters/configured-auth.ts`), refused personal tokens (`server-lib/failed-sign-ins.ts`) and the tokens a member
  list still names (`server-lib/personal-tokens.ts`). A key with the world in it needs no record of the last world seen,
  so the shapes `processState` shares stay as they are and take no new version. The old world's keys go when
  those bounded sets make room.

The org rows a server render shares (`adapters/org-rows.ts`) are keyed on the world too: without that, a reset between
two reads of one render would pair the new world with a row of the old one, and the sighting would fail as before. This
was read from the code: React's `cache` does nothing outside a server render, so the test holds the re-read alone.

A deployment has no simulated world: the count stays 0 there, so every key and every write is as before.

Left: the two refusal writers take the world when they write, not when the row was read, so a reset in that gap still
reaches the next world (safeinsights/sssb#1305). And the 60 s memory of an invitee with no tenant to write, and the once-per-process line about one with several, are
keyed by person alone. Neither is a record a restored world would lack.
