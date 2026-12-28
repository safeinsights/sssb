---
'@sssb/kit': minor
---

### The `theme-contrast` check now judges the user menu's initials

**Kind.** seam

**Action.** required

**What changed.** The conformance suite's `theme-contrast` check holds the white initials in the user menu to 4.5:1 on
their fill, which is shade 6 of Mantine's `dark` palette unless you name another. A `themeOverride` that replaces `dark`
with a palette whose shade 6 is too light now fails it, naming `user menu initials`.

**To adopt.** Nothing unless your `themeOverride` replaces `dark` and the check fails. Then give the initials a darker
fill, `other: { sssbAvatar: '<a colour>' }` in `themeOverride`, or darken shade 6.
