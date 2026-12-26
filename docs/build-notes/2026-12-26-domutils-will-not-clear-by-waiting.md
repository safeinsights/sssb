# The domutils alerts will not clear by waiting alone

2026-12-26 · `ci/require-drills-and-reach` · safeinsights/sssb#1217

domutils 4.1.0 fixes all six alerts. An adopter's install reaches 3.2.2 by two paths, both from `@sssb/kit`:

- **`@react-email/render` 2.3.2 → `html-to-text` 10 → `htmlparser2` 10.** `html-to-text`'s maintainer expects a major
  release for it (html-to-text/node-html-to-text#332), and react-email means to replace `html-to-text` in its own next
  major (resend/react-email#2961). Either reaches us as a new `@react-email/render`, a direct dependency of the kit, so
  Dependabot's monthly version update opens that pull request even though its security update cannot.
- **`@react-email/components` 1.0.12 → `@react-email/render` 2.0.6, pinned exactly → `html-to-text` 9 → `htmlparser2` 8.** The components it is made of (`button`, `body`, `section`, `preview`) are marked "no longer supported" on npm, and
  its last release was in April 2026. Waiting is not likely to clear this path: the kit has to stop depending on it.

- **An override is no way round.** It does not reach an adopter's workspace, and domutils 4 works on domhandler 6's
  nodes where `htmlparser2` 8 and 10 build domhandler 5's.
- **The affected functions are not reached.** `html-to-text` calls `parseDocument` alone, and `htmlparser2` uses domutils
  only for `getFeed`, inside `parseFeed`, and to re-export it. Read in the published code of both versions of each.
