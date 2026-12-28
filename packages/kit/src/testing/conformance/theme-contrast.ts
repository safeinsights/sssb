import type { MantineThemeOverride } from '@mantine/core'
import { expect } from 'vitest'
import { tenants } from '@sssb/app-config/seed'
import { getTenantTheme } from '../../theme'
import { themeContrastFailures } from '../../theme-contrast'
import type { CheckImpl } from './types'

/**
 * `theme-contrast`: text in every theme the app renders clears WCAG AA's 4.5:1 in the light scheme (safeinsights/sssb#458, #787), on a
 * filled control and as a link, an outline, light or subtle text, and AAA's 7:1 as text where the reader's system asks
 * for more contrast. The themes are `getTenantTheme`'s: the deployment's (`params.ui.theme`) and each seed tenant's,
 * with the app's own `themeOverride` merged in, and the `themeFunctions` it passes the suite merged as SSSB's provider
 * merges them. The judgement is `@sssb/kit/theme-contrast`'s, which an app may call outside a test; the resolver is
 * asked for Mantine's variants and for each of the app's own (`themeVariants`), in every colour
 * (safeinsights/sssb#945), and for the main button variant the theme names, in the primary.
 * SSSB's own test of its theme (`../../theme-contrast.test.tsx`) runs the same computation.
 */

/** The themes an app renders: the one for no tenant (a signed-out page, the static demo) and each seed tenant's. */
function renderedThemes(): { name: string; theme: MantineThemeOverride }[] {
    return [
        { name: 'no tenant', theme: getTenantTheme() },
        ...tenants.map((tenant) => ({ name: `tenant ${tenant.slug}`, theme: getTenantTheme(tenant.slug) })),
    ]
}

export const themeContrast: CheckImpl = {
    tests: {
        'text on filled controls, links and outline, light and subtle controls clears 4.5:1 in every theme the app renders':
            ({ theme: app }) => {
                const options = { themeFunctions: app?.functions, themeVariants: app?.variants }
                for (const { name, theme } of renderedThemes()) {
                    const failing = themeContrastFailures(theme, options).filter(
                        (failure) => !failure.control.endsWith('(more contrast)'),
                    )
                    expect(
                        failing,
                        `${name}: below 4.5:1 (src/app-config/identity.ts's themeOverride, or the themeFunctions passed to the suite?)`,
                    ).toEqual([])
                }
            },
        'text clears 7:1 in every theme the app renders where the system asks for more contrast': ({ theme: app }) => {
            const options = { themeFunctions: app?.functions, themeVariants: app?.variants }
            for (const { name, theme } of renderedThemes()) {
                const failing = themeContrastFailures(theme, options).filter((failure) =>
                    failure.control.endsWith('(more contrast)'),
                )
                expect(failing, `${name}: below 7:1 under prefers-contrast: more`).toEqual([])
            }
        },
    },
}
