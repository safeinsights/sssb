---
'@sssb/kit': patch
---

### The tick runs exports after the erasure replay, and an export's run replays its tenant's log first

**Kind.** seam

**Action.** optional

**What changed.** The scheduled tick runs erasures (until 18 seconds), then the replay of erasures after a backup
restore (until 20), then exports (until 21). Before it makes a copy, an export's run, in the tick or called directly,
replays its own tenant's erasure log (at most 20 entries, starting none after 3 seconds) unless the tick has already found that
log clean, and makes no copy until every erasure a restore undid there is open again: otherwise it gives its claim back
with no attempt spent, the row's `last_error` says `export.replay`, and the tick counts the export as `deferred`. An
export's run now cancels only beside an erasure of the person that is running or settling, not one in its hold (whose
own run deletes the copy later); `downloadExport` refuses a copy beside such an erasure, and the tick expires it early.
A copy's build has 10 seconds from the end of that replay and, in the tick, never runs past 27 seconds from the
tick's start. The tick's answer gains `personalDataExports` beside `personalData` (now the erasures alone).

**To adopt.** Nothing, unless a test of your cron route compares the tick's answer exactly (`toEqual`): add
`personalDataExports`, or compare with `toMatchObject` as the generated app does.
