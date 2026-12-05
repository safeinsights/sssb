---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### Theme tokens from deployment config

**Kind.** seam

**Action.** optional

**What changed.** A deployment can set its primary color and radius in config: `params.ui.theme`, which
`getTenantTheme` reads through a new optional export of the identity seam, `themeTokens`, and `SssbApp` checks at synth.
Each token is the tenant's own seed value, else the deployment's, else what it was before; it holds under every org
source. `SeedTenant`'s `themePrimaryColor` and `themeRadius` are now optional, `getTenantTheme`'s slug may be left out,
and the token types are published at `@sssb/kit/core/theme-tokens`. With no tokens set, pages render as before.

**To adopt.** Add `config/theme.ts`:

```ts
import type { ThemeTokens } from '@sssb/kit/core/theme-tokens'

export const theme: ThemeTokens = { primaryColor: 'violet', radius: 'sm' }
```

Put it in `config/params.ts` as `ui: { theme }`, and in `src/app-config/identity.ts` write
`export { theme as themeTokens } from '../../config/theme'` (both are needed: the app renders the export, synth checks
the parameter). A tenant whose seed record sets a token keeps it, so leave the token out of the record of a tenant that
should take the deployment's. Code of yours that reads `themePrimaryColor` or `themeRadius` from a `SeedTenant` now
gets `undefined` in its type.

**Now deletable.** A seed record added or edited only to give a deployment its look; a hand-merged theme override
around `getTenantTheme` for the primary color or radius.
