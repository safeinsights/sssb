---
'@sssb/kit': patch
---

### The size bound on a copy of a person's data

**Kind.** operator

**Action.** optional

**What changed.** A copy of a person's data is built in the server's memory and refused past
`PERSONAL_DATA_EXPORT_MAX_BYTES` bytes (25 MiB by default). A malformed value stops the server at boot. The cutover row
`personal-data-export-size` covers measuring it.

**To adopt.** Nothing, unless a person's copy can be larger: then set `PERSONAL_DATA_EXPORT_MAX_BYTES` on the server to
a whole number of bytes the function's memory can hold. `SssbApp` has no prop for it yet
(safeinsights/sssb#382). A copy must also be read and zipped within 10 seconds (`exportBudgetMs`, counted from the end
of the run's replay of its tenant's erasure log) and, in the scheduled tick, by 27 seconds from the tick's start,
whichever comes first, or the export fails `export.timeout` and, after five attempts, ends blocked; that budget is not
a server setting.
