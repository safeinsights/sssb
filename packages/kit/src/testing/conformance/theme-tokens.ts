import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { parseThemeTokens } from '../../core/theme-tokens'
import { seamThemeTokens } from '../../seam-theme-tokens'
import type { CheckImpl } from './types'

/**
 * `theme-tokens`: the theme the app renders is the one its deployment declares. `getTenantTheme` reads the identity
 * seam's optional `themeTokens`, while `SssbApp` checks `params.ui.theme` (`config/params.ts`): an app that set only
 * the parameter would deploy and show nothing of it, and one that set only the export would skip synth's check. An app
 * that sets neither passes.
 */
export const themeTokens: CheckImpl = {
    tests: {
        "params.ui.theme and the identity seam's themeTokens agree": async ({ appDir }) => {
            const file = path.join(appDir, 'config/params.ts')
            const loaded = existsSync(file) ? ((await import(/* @vite-ignore */ file)) as ParamsModule) : {}
            expectThemesAgree(seamThemeTokens(), loaded.params?.ui?.theme)
        },
    },
}

interface ParamsModule {
    params?: { ui?: { theme?: unknown } }
}

/** Fails unless the seam's `themeTokens` and `params.ui.theme` set the same tokens, each one SSSB takes. */
export function expectThemesAgree(rendered: unknown, declared: unknown): void {
    expect(
        parseThemeTokens(rendered),
        "config/params.ts's params.ui.theme and the themeTokens export of src/app-config/identity.ts differ: the app " +
            'renders the export, so make it the parameter',
    ).toEqual(parseThemeTokens(declared))
}
