---
'@sssb/create': patch
---

### The generated seed has a person with the role `staff`

**Kind.** scaffold

**Action.** optional

**What changed.** The generated world had no one with the role `staff`, so nothing in it showed that a notice to a team's
managers reaches staff too. It now has Lena Staff, in the same team as its admin.

**To adopt.** If your seed (`src/seed/index.ts`) has no `staff` person, give one of your teams one:
`memberships: [{ orgSlug: '<team>', role: 'staff' }]`.
