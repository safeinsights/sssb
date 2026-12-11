---
'@sssb/kit': minor
---

### The people directory's table, erased and copied with the person

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0028 adds `people_directory`: one row per person per team, holding the name and,
only while the identity provider says it is verified, the primary address their own session carried, the team's
provider binding when the row was written, and when the person was first and last seen there. It is tenant-scoped
under the standard forced policy, its team is held to its own tenant (`(tenant_id, org_id)` references
`organizations`, cascading when the team is deleted), and `app_user` may SELECT and INSERT, UPDATE only the name,
address, binding and last sighting, and never DELETE. The migration also replaces `sssb_erase_person`: an erasure now
deletes the person's directory rows and clears one of their addresses from any other account's row, reported
together as `people_directory` in its counts. Their copy of their data gains a `peopleDirectory` section (labels in
both of SSSB's catalogs), and the replay after a restore finds a person by a restored row's id or address. From this
release on, the auth port writes the table as people use the app, unless you turn it off ("The people directory
records people from their own sessions", in this release). The migration names only the objects it creates or
replaces, so it runs the same before or after your own migrations.

**To adopt.** Nothing in your code. Your privacy notice should say what the table keeps (see the recording entry). If
your inventory names an export section `peopleDirectory`, in any case, rename it: the conformance suite's
`personal-data` check fails two sections whose names differ only by case.
