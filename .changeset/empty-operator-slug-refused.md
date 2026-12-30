---
'@sssb/kit': minor
---

### An empty `staffOrgSlug` is refused, and an app with one does not build

**Kind.** seam

**Action.** required

**What changed.** An empty `staffOrgSlug` (`''`, or only spaces) named no team, so the app had no operators without saying so.
It is now refused: the real-mode `next build` and `sssb check-real-env` fail, `pnpm dev` answers its pages and API routes
with a 500, and the `operator-team` check fails, each naming the file. In an app that opted out of that check, others of
the conformance suite fail with the same message. The slug is in your source, so what is already deployed goes on
serving, and it is the next build that stops.

**To adopt.** Look at `staffOrgSlug` in `src/app-config/abilities.ts`. If it holds a slug, there is nothing to do. If it is
empty, name your operators' team, or set it to `null` if the app has none, in the branch that upgrades: `null` does not
compile on 0.43.0.
