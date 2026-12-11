---
'@sssb/kit': minor
---

### The generated app has a team page

**Kind.** scaffold

**Action.** optional

**What changed.** The starter now carries a team page, `src/app/[locale]/(protected)/org/`, and its routes under
`src/app/api/org/`. Every member of a team sees its members and pending invitations. Its managers invite people,
change roles, remove members, withdraw invitations and rename the team.

**To adopt.**

- Copy the starter's `src/app/[locale]/(protected)/org/` directory and its `src/app/api/org/` routes into your app.
- Link the page from your navigation.

**Now deletable.** A team page of your own that only lists members and invites.
