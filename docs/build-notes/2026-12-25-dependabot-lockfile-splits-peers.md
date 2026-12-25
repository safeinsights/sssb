# Dependabot's lockfile leaves the kit's peers on the old version

2026-12-25, `deps/december-updates` (safeinsights/sssb#1109, safeinsights/sssb#875, safeinsights/sssb#874).

- **What happened.** Dependabot raised a shared package in the apps and the root, and left the version `packages/kit`'s
  peer range had resolved to, because the range still admitted it. The install then held two copies: `@types/react` in
  safeinsights/sssb#875 (`sssb doctor` failed it), and `next`, `@mantine/core` and `kysely` in safeinsights/sssb#1109
  (the typecheck failed on two `Transaction` types).
- **The fix.** `pnpm dedupe --lockfile-only` after the bump. It also moves other packages to a newer version their
  ranges and the two-day release age admit, so read what it moved: here it took `@anthropic-ai/sdk` to 1.25 where
  Dependabot had 1.23.
- **What the updates themselves changed**, each found by a test that pins it: the Anthropic SDK now reports a streamed
  body that dies as an `APIConnectionError` (the adapter already mapped one to `connection-lost`); Sentry adds two
  default integrations, `ORPC` and `TanStackAI`, which the baseline's allowlist drops; Mantine 9.9 names its class maps
  `<Name>.module.css.mjs`; and `actions/setup-node`'s new pin is in the release job, whose hash is reviewed by hand.
