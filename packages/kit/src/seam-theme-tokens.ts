import * as appIdentity from '@sssb/app-config/identity'

/**
 * The identity seam's `themeTokens`, looked up rather than imported by name since an app need not export it. Asked
 * with `in` first: a test's mock of the seam throws on reading a key it does not return.
 */
export function seamThemeTokens(): unknown {
    return 'themeTokens' in appIdentity ? (appIdentity as Record<string, unknown>)['themeTokens'] : undefined
}
