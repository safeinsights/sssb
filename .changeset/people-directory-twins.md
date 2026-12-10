---
'@sssb/kit': patch
---

### The Simulator shows where the people directory has seen each person

**Kind.** seam

**Action.** none

**What changed.** The Simulator's People tab, on `pnpm dev` and in the static demo, shows under each person the teams
the people directory has recorded them in, and when. The static demo records a person it signs in, and their copy of
their data now holds those rows. A `Person` handed to `PeopleApp` takes an optional `lastSeen`, and the static
demo's `DemoWorld` gains `directory`. A name saved on the demo's profile now stays with that person: it no longer
shows as the name of the next person signed in.
