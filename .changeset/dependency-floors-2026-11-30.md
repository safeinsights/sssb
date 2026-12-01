---
'@sssb/kit': patch
'@sssb/eslint-plugin': patch
'@sssb/tools': patch
'@sssb/cdk': patch
'@sssb/create': patch
---

### Dependency floors raised to November's releases

**Kind.** none

**Action.** none

**What changed.** The packages' own dependency ranges move up to current releases, with no peer range changed.
`@sssb/kit`: `@anthropic-ai/sdk` `^1.14.0`, the six `@aws-sdk/*` clients `^3.1179.0`, `@clerk/nextjs` `^7.10.10`,
`@formatjs/icu-messageformat-parser` `^3.5.23`, `@mantine/form` `^9.8.2`, `@sentry/nextjs` `^11.20.0` and `jose`
`^6.2.18`. `@sssb/eslint-plugin`: `ignore` `^7.0.17` (from `^5.3.2`; the patterns the preset and your
`sssb.vendors` entries use match as before), `typescript-eslint` `^8.74.0` and `eslint-config-prettier` `^10.1.9`.
`@sssb/tools`: `postcss` `^8.5.34`. A newly generated workspace's app asks for `@mantine/core` `^9.8.2`, `next-intl`
`^4.16.2` and `vite` `^8.4.0`, and its infra for `aws-cdk-lib` `^2.278.0` and `aws-cdk` `^2.1149.0`. Sentry 11.20
installs two more default integrations on Node, `ClickHouse` and `PiAi`; SSSB's privacy baseline keeps only the
default integrations on its allowlist (Sentry 10's, and their two 11.x successors), so it drops both and what Sentry
collects is unchanged.

**To adopt.** Nothing is required. The new floors resolve on the next `pnpm install` after the upgrade; a workspace
that lists one of these packages itself keeps its own range.
