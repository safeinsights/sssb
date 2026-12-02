---
'@sssb/kit': patch
---

### The tick builds copies of people's data after the erasure replay

**Kind.** seam

**Action.** optional

**What changed.** The scheduled tick runs erasures, then the replay of erasures after a backup restore, then exports,
so a copy is never built for a person a restore had brought back. Its answer gains `personalDataExports` beside
`personalData` (now the erasures alone), and an export's default build budget is 6 seconds.

**To adopt.** Nothing, unless a test of your cron route compares the tick's answer exactly (`toEqual`): add
`personalDataExports`, or compare with `toMatchObject` as the generated app does.
