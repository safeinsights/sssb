# The kit renders its own emails, without react-email

2026-12-26 · `fix/kit-email-without-html-to-text` · safeinsights/sssb#1217

Six advisories on `domutils` 3 reached every adopter through `@react-email/render` and `@react-email/components`. The
second is made of packages marked no longer supported on npm, and pins an old `render` exactly, so no upstream release
was going to clear it. The maintainer chose to replace both rather than wait.

- **Three pieces in `packages/kit/src/email`.** `layout.tsx` holds the frame and the few parts the three templates use,
  derived from react-email's under its licence. `render.ts` calls `react-dom/server`. `plain-text.ts` writes the text part.
- **Held to what was sent before.** `email-output.test.ts` recorded both parts of every email over react-email first.
  Only React's own `<!--body-->` comment moved. The plain text was also compared with `html-to-text`'s over 60,000 random
  valid documents, with no difference; that comparison is not kept, since it would keep the package.
- **`plain-text.ts` reads React's output, not HTML from anywhere.** React closes every tag and escapes everything typed.
  It keeps its own stack, so a deep document cannot overflow it.
- **Refused: react-email's `unstableToPlainText`.** It is in the package that brings `domutils` in, and is not yet stable.
- **Refused: `react-email` 6, which took the components in.** It depends on `@react-email/render`, and on a bundler and a
  socket server besides.
- **`react-dom` and `@types/react-dom` are peers**, by the rule for what an app must hold one copy of.
- **A leftover, named in the changeset.** `posthog-node` has `@react-email/render` as an optional peer, and pnpm keeps one
  it finds in a lockfile, through an update and `pnpm dedupe`. A fresh install has none. A temporary override of `-` clears
  it, here and in an adopter's workspace.
