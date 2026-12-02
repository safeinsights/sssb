---
'@sssb/create': patch
'@sssb/tools': patch
---

### The starter labels the sections of a person's copy

**Kind.** scaffold

**Action.** optional

**What changed.** A generated app's catalogs have a `personalDataSections` namespace with the title and description of
its Items section, which a person's copy of their data shows.

**To adopt.** An app generated before this release adds the namespace for its own sections (the seam changeset says
how).
