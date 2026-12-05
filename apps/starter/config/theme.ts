import type { ThemeTokens } from '@sssb/kit/core/theme-tokens'

/**
 * The deployment's theme tokens, `params.ui.theme` (./params.ts): `primaryColor`, one of Mantine's colour names, and
 * `radius`, `xs` to `xl`. A tenant whose seed record sets a token keeps it; a token left out here is SSSB's own.
 * For example `{ primaryColor: 'violet', radius: 'sm' }`.
 *
 * In a file of its own because the identity seam (`src/app-config/identity.ts`) hands it to SSSB's `getTenantTheme`,
 * which also runs in the static demo's browser bundle: importing `params` there would put every parameter in it.
 */
export const theme: ThemeTokens = {}
