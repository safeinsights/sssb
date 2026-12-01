---
'@sssb/kit': patch
---

### The analytics adapter now runs on posthog-node 6

**Kind.** operator

**Action.** optional

**What changed.** `@sssb/kit` now depends on `posthog-node` `^6.2.0` (it was `^5.56.4`). The real analytics adapter
calls the same three things it did (the client's constructor, `captureImmediate` and `isFeatureEnabled`), and behaves
as before: a flag read still answers its default after `FLAG_TIMEOUT_MS` (one second) with no retry, and a capture
still gives up after `CAPTURE_TIMEOUT_MS` (two seconds), logs the drop and never throws. What posthog-node 6 changes
underneath is where events go and what it accepts. Capture now posts to `/i/v1/analytics/events` with the project
token in an `Authorization: Bearer phc_…` header, not in the body; feature flag requests are unchanged. A personal API
key (`phx_…`) given as the project key now disables the client, which then sends nothing. PostHog drops an event whose
name or distinct id is over 200 UTF-8 bytes.

**To adopt.** Nothing, if the host your deployment's server sends to (`POSTHOG_HOST`) is PostHog's own or its managed
reverse proxy. If it is a reverse proxy of your own, before you deploy this release make it forward
`/i/v1/analytics/events`, pass `Authorization` through when it starts with `Bearer phc_`, and pass every `PostHog-*`
header, `Content-Type`, `Content-Encoding` and `User-Agent` through unchanged: posthog-node's `MIGRATION.md`,
"Prepare your proxy", has the full list. Without that, PostHog refuses the events and they are lost (each failed batch
logs one `[PostHog]` warning); pages and flag reads are unaffected. Check that the key your deployment sets
(`POSTHOG_KEY`) is the project key (`phc_…`).
