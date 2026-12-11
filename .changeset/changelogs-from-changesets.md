---
'@sssb/kit': patch
---

### Each package's changelog entry lists the release's changes and links its notes

**Kind.** none

**Action.** none

**What changed.** From this release, an `@sssb/*` package's `CHANGELOG.md` entry in SSSB's repository gives the version, the titles of the
changes that name the package (under Minor Changes or Patch Changes), and a link to the release notes, which hold
each change in full. Earlier entries are unchanged: the full text, with a commit hash on each change. The release checks every
byte of the notes and the changelogs against the reviewed release-note entries before it is cut.
