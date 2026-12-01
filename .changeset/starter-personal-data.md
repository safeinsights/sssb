---
'@sssb/create': patch
---

### The starter's personal-data inventory

**Kind.** scaffold

**Action.** optional

**What changed.** A generated app now has `src/app-config/personal-data.ts`, the inventory the new required seam module
asks for: a person may erase themselves after a 14-day hold that tells the operators, and may ask for a copy of their
data; Items' creator becomes an unlinked token. `sssb remove-items` empties its `tables` with the Items slice.

**To adopt.** An app generated before this release writes the module itself (the seam changeset says how). To start
from the starter's, copy `src/app-config/personal-data.ts` from SSSB's repository at your release and classify your
own tables in it.
