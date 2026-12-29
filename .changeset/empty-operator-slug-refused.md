---
'@sssb/kit': minor
---

### An empty `staffOrgSlug` is refused, and a deployment with one does not boot

**Kind.** seam

**Action.** required

**What changed.** An empty `staffOrgSlug` (`''`, or only spaces) named no team, so the app had no operators without saying so.
It is now refused: a deployment does not boot, `pnpm dev` answers its pages and API routes with a 500, and the `operator-team` check fails, each
naming the file. An app that opted out of that check sees it first when it starts.

**To adopt.** Look at `staffOrgSlug` in `src/app-config/abilities.ts` before you upgrade. If it is empty, name your operators'
team, or set it to `null` if the app has none. If it holds a slug, there is nothing to do.
