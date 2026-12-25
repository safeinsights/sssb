---
'@sssb/kit': patch
'@sssb/tools': patch
'@sssb/eslint-plugin': patch
'@sssb/create': patch
---

### December's dependency updates

**Kind.** none

**Action.** none

**What changed.** SSSB's packages take the current minor and patch releases of what they depend on, Clerk (7.15), the
Anthropic SDK (1.23), Sentry (11.28), posthog-node (6.13), the AWS SDK and typescript-eslint (8.76) among them, and a
newly generated workspace starts on Next 16.5, Mantine 9.9, next-intl 4.17, Playwright 1.66 and Vite 8.4.4. The kit's
peer ranges are unchanged, so an existing app moves its own Next, Mantine or kysely when it chooses. The reusable
workflow (`app-checks.yml`) runs `actions/setup-node` 7.2.0.
