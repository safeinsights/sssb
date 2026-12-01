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
a whole number of bytes the function's memory can hold.
