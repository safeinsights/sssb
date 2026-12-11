---
'@sssb/kit': minor
---

### Name the people the directory records under a fixed org source

**Kind.** seam

**Action.** optional

**What changed.** A fixed org source places everyone the identity provider signs in in the home org, another
product's people included on a shared instance, so the people directory records nobody there unless the app says
whom. The abilities seam takes an optional `peopleDirectoryRecords` export, a `PeopleDirectoryRule` from the new
`@sssb/kit/core/people-directory`, which also holds the directory's reader types. Only `true` records; anything else, a
throw included, records nothing; a throw holds off that person a while, and the rule is asked again. Under the
provider's organizations the rule is not asked.

**To adopt.** On a fixed org source, to have your own people named, export the rule from
`src/app-config/abilities.ts`, keyed on the user id from your own data and never on an address:
`export const peopleDirectoryRecords: PeopleDirectoryRule = async ({ userId }, { db }) => isOneOfOurs(db, userId)`,
with `import type { PeopleDirectoryRule } from '@sssb/kit/core/people-directory'`. The module is bundled for the browser
too, so import types only.
