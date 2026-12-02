---
'@sssb/kit': patch
---

### The tick bounds an erasure's run, runs exports after the erasure replay, and an export's run replays its tenant's log first

**Kind.** seam

**Action.** optional

**What changed.** The scheduled tick runs erasures (until 18 seconds), then the replay of erasures after a backup
restore (until 20), then exports (until 21). Before it makes a copy, an export's run, in the tick or called directly,
replays its own tenant's erasure log (at most 20 entries, starting none after 3 seconds) unless the tick has already found that
log clean, and makes no copy until every erasure a restore undid there is open again: otherwise it gives its claim back
with no attempt spent, the row's `last_error` says `export.replay`, and the tick counts the export as `deferred`. An
export's run cancels only beside an erasure of the person that is running or settling, not one in its hold (whose
own run deletes the copy later); `downloadExport` refuses a copy beside such an erasure, and the tick expires it early.
A copy's build has 10 seconds from the end of that replay and, in the tick, never runs past 27 seconds from the
tick's start. An erasure's run starts no step, and no identity-provider call (the lookups of the person's addresses
included), past 19 seconds from the tick's start (`PERSONAL_DATA_ERASE_DEADLINE_MS`): it releases the request where it
is, due at once with no attempt spent, the row's `last_error` says `erase.deadline`, and the tick counts it `deferred`
in `personalData`; a later tick goes on where it stopped, every step being idempotent and step 3 keeping its progress
on the row. A release straight after a release backs off only when the run between them made no progress (finished
none of step 3's calls): it then keeps its attempt and is due after the backoff, so a request that never fits in a
tick shows on its row and stops taking every tick's erasure window. An erasure the backup held from before its first
pass, whose own entry is in the erasure log, is not run until the replay resumes it: it is released untouched, due at once, its
`last_error` `erase.replay`, counted `deferred`, for the tick's replay to resume. An erasure's claim counts an attempt,
as an export's does, and a run that ends well gives it back, so a run the server cuts off backs off and shows on the
row. The replay's read of a tenant's values stops at its deadline too,
leaving the entry for a later tick and counting it `deferred` in `erasureReplay`. The tick's answer has `personalDataExports` beside
`personalData` (the erasures alone). The personal-data work runs after the tick's wake of the database, never before it or between its parts, and its
windows count from the tick's start, not from the wake, so its deadlines stay inside the server's 30 seconds after
any wake. After a wake of a second or more, a tick whose erasures, replay or exports stopped on their window having
started nothing is incomplete: the cron route answers 503 (`tick-incomplete`), and `starved` (`TickDrain`) names
`personal-data`.

**To adopt.** Nothing, unless a test of your cron route compares the tick's answer exactly (`toEqual`): add
`personalDataExports`, or compare with `toMatchObject` as the generated app does. Code that handles every `TickDrain` adds
`'personal-data'`.
