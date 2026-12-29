---
'@sssb/tools': minor
---

### `sssb doctor` fails a peer below the range `@sssb/kit` declares

**Kind.** seam

**Action.** required

**What changed.** `sssb doctor` compares each app's copy of `@sssb/kit`'s peers with the ranges the installed kit declares. A copy below its range fails, and so does `@electric-sql/pglite` above its range; another peer above its range is only reported, unless your root declares it and the app does not (`typescript` in a generated workspace, say): pnpm can then give the kit a copy of its own, and doctor fails that second copy, as before. pnpm installs all of these with no more than a warning. `pnpm verify` and CI's lint job run doctor, so the pull request that upgrades is red until such a peer is moved. No deployment is affected.

**To adopt.** On 0.43.0, whose ranges are the same, `pnpm peers check` lists most of them before you upgrade. Run `pnpm exec sssb doctor` after upgrading. For each line it fails, do what it says: run its `pnpm add`, or set the catalog entry it names and run `pnpm install`; where it names an override, raise or remove that too. After a pglite move across releases (0.5 to 0.6 or back), delete `.data/pglite`.
