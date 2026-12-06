import { createTheme, type MantineThemeOverride } from '@mantine/core'
import { findTenant, tenants } from '@sssb/app-config/seed'
import { parseThemeTokens } from './core/theme-tokens'
import { seamThemeTokens } from './seam-theme-tokens'

/**
 * Per-tenant theming seam (ADR-0005). A tenant's theme comes from its seed record, then the deployment's tokens
 * (`getTenantTheme`, below); each seeded tenant here and in a generated app has a distinct theme so the seam stays
 * exercised.
 */
/**
 * The first seeded tenant's slug, from the app's OWN seed rather than named here: a framework constant spelling one
 * app's tenant slug is a weld, and the second app had to work around it. A layout that passes it for a signed-out page
 * themes that page as this tenant, so its own tokens beat the deployment's; passing no slug does not.
 */
export const DEFAULT_TENANT_SLUG = tenants[0]?.slug ?? ''

/**
 * The theme of the tenant `tenantSlug` names, or of no tenant (a signed-out page). Each token is the first of: the
 * tenant's own seed value; the deployment's (`themeTokens`, the identity seam's optional export of
 * `params.ui.theme`); for a tenant with no seed record, or none, the first seeded tenant's; SSSB's default.
 */
export function getTenantTheme(tenantSlug?: string): MantineThemeOverride {
    const deployment = parseThemeTokens(seamThemeTokens())
    const own = tenantSlug === undefined ? undefined : findTenant(tenantSlug)
    const standIn = own ? undefined : tenants[0]
    return createTheme({
        primaryColor: own?.themePrimaryColor ?? deployment.primaryColor ?? standIn?.themePrimaryColor ?? 'indigo',
        // White on primary (filled buttons, badges): Mantine's default shade 6 fails WCAG AA's 4.5:1 for most hues.
        // Shade 8 passes for more, not all: safeinsights/sssb#458.
        primaryShade: 8,
        // Deliberately non-default shape token so a tenant switch is visibly a THEME switch
        // (buttons/cards change roundness, not just hue) and Mantine defaults can't mask a
        // broken seam.
        defaultRadius: own?.themeRadius ?? deployment.radius ?? standIn?.themeRadius ?? 'md',
    })
}
