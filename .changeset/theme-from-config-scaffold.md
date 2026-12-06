---
'@sssb/kit': minor
---

### A signed-out page and the static demo take the deployment's theme

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's locale layout calls `getTenantTheme(user?.tenantSlug)`, with no fallback slug, so a
signed-out page takes the deployment's theme tokens and otherwise the first seeded tenant's, as before. It no longer
imports `tenants`, and its authorization exemption no longer names it. Its static demo calls `getTenantTheme()`, so the
demo shows the deployment's tokens too.

**To adopt.** In `src/app/[locale]/layout.tsx`, drop the fallback slug and the `tenants` import, and in
`src/demo-static/main.tsx` call `getTenantTheme()` and drop its `tenants` import. In
`authz-exemptions.mjs`, remove `tenants` from the `[locale]/layout.tsx` entry's `names`: the conformance suite fails a
listed name no page uses. Left as it is, your layout themes a signed-out page as the tenant it names, whose own seed
tokens beat the deployment's.

**Now deletable.** A fallback tenant slug passed to `getTenantTheme` in a layout or the static demo.
